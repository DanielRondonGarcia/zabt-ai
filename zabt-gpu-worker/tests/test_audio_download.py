# SPDX-License-Identifier: AGPL-3.0-only
import asyncio
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import aiohttp
import pytest
from src.audio_download import AudioDownloadError, download_audio


@pytest.fixture
def service():
    class Handler(BaseHTTPRequestHandler):
        attempts = 0
        headers_started = threading.Event()

        def log_message(self, *args):
            pass

        def do_GET(self):
            Handler.last_path = self.path
            if self.path.startswith("/slow-headers"):
                Handler.headers_started.set()
                time.sleep(2.0)
            if self.path.startswith("/retry"):
                Handler.attempts += 1
                if Handler.attempts == 1:
                    self.send_response(503)
                    self.end_headers()
                    return
            self.send_response(200)
            if self.path.startswith("/exact"):
                self.send_header("Content-Length", str(1024 * 1024))
            if self.path.startswith("/short"):
                self.send_header("Content-Length", str(2 * 1024 * 1024))
            if self.path.startswith("/declared"):
                self.send_header("Content-Length", str(1024 * 1024 + 1))
            try:
                self.end_headers()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return
            try:
                if self.path.startswith("/slow"):
                    for _ in range(20):
                        self.wfile.write(b"x")
                        self.wfile.flush()
                        time.sleep(0.05)
                else:
                    self.wfile.write(b"x" * (1024 * 1024))
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}", Handler
    server.shutdown()
    server.server_close()
    thread.join()


def test_normal_and_failure_benchmark(service, tmp_path):
    base, _ = service
    dest = tmp_path / "audio"
    start = time.monotonic()
    download_audio(base + "/normal", str(dest), max_bytes=1024 * 1024, deadline_seconds=3)
    print("after normal bytes", dest.stat().st_size, "seconds", round(time.monotonic() - start, 4))
    assert dest.stat().st_size == 1024 * 1024
    start = time.monotonic()
    with pytest.raises(AudioDownloadError):
        download_audio(
            base + "/short?secret=hidden",
            str(dest),
            max_bytes=3 * 1024 * 1024,
            deadline_seconds=3,
            max_attempts=1,
        )
    print(
        "after short partial bytes",
        dest.stat().st_size if dest.exists() else 0,
        "seconds",
        round(time.monotonic() - start, 4),
    )
    assert not dest.exists()


@pytest.mark.parametrize("endpoint", ["/normal", "/declared"])
def test_size_limit(service, tmp_path, endpoint):
    dest = tmp_path / "audio"
    with pytest.raises(AudioDownloadError, match="size"):
        download_audio(service[0] + endpoint, str(dest), max_bytes=4096, max_attempts=1)
    assert not dest.exists()


def test_retry_and_secret(service, tmp_path, caplog):
    base, handler = service
    dest = tmp_path / "audio"
    download_audio(
        base + "/retry?secret=hidden", str(dest), max_bytes=1024 * 1024, deadline_seconds=3
    )
    assert handler.attempts == 2 and "secret=hidden" not in caplog.text
    with pytest.raises(AudioDownloadError) as exc:
        download_audio(base + "/declared?secret=hidden", str(dest), max_bytes=10, max_attempts=1)
    assert "secret=hidden" not in str(exc.value) and not dest.exists()


def test_deadline(service, tmp_path):
    dest = tmp_path / "audio"
    start = time.monotonic()
    with pytest.raises(AudioDownloadError):
        download_audio(
            service[0] + "/slow", str(dest), max_bytes=1000, deadline_seconds=0.2, max_attempts=1
        )
    assert time.monotonic() - start < 0.8 and not dest.exists()


def test_cancel_and_non_http(tmp_path):
    dest = tmp_path / "audio"
    with pytest.raises(AudioDownloadError):
        download_audio("file:///sensitive", str(dest))
    with pytest.raises(AudioDownloadError, match="cancel"):
        download_audio("http://127.0.0.1:1/", str(dest), cancelled=lambda: True)
    assert not dest.exists()


def test_known_length_succeeds(service, tmp_path):
    dest = tmp_path / "audio"
    download_audio(service[0] + "/exact", str(dest), max_bytes=1024 * 1024)
    assert dest.stat().st_size == 1024 * 1024


def test_invalid_url_does_not_expose_secret(tmp_path):
    with pytest.raises(AudioDownloadError) as exc:
        download_audio("http://invalid:port?secret=hidden", str(tmp_path / "audio"), max_attempts=1)
    assert "secret=hidden" not in str(exc.value)


@pytest.mark.parametrize("entrypoint", ["handler", "server"])
def test_entrypoints_use_bounded_downloader_and_clean_failure(
    service, tmp_path, monkeypatch, entrypoint
):
    import importlib
    import sys
    import types

    fake_torch = types.SimpleNamespace(cuda=types.SimpleNamespace(is_available=lambda: False))
    fake_whisper = types.SimpleNamespace(load_model=lambda *a, **k: object())
    fake_sentry = types.SimpleNamespace(capture_exception=lambda exc: None, flush=lambda **kw: None)
    fake_runpod = types.SimpleNamespace(
        serverless=types.SimpleNamespace(progress_update=lambda *a: None)
    )
    for name, value in [
        ("torch", fake_torch),
        ("whisperx", fake_whisper),
        ("sentry_sdk", fake_sentry),
        ("runpod", fake_runpod),
    ]:
        monkeypatch.setitem(sys.modules, name, value)
    sys.modules.pop("src." + entrypoint, None)
    module = importlib.import_module("src." + entrypoint)
    created = []
    real_temp = module.tempfile.NamedTemporaryFile

    def temp(*args, **kwargs):
        kwargs["dir"] = tmp_path
        f = real_temp(*args, **kwargs)
        created.append(f.name)
        return f

    monkeypatch.setattr(module.tempfile, "NamedTemporaryFile", temp)
    monkeypatch.setattr(
        module,
        "download_audio",
        lambda url, path: download_audio(
            url, path, max_bytes=3 * 1024 * 1024, max_attempts=1, deadline_seconds=3
        ),
    )
    url = service[0] + "/short?secret=hidden"
    if entrypoint == "handler":
        result = module.handler({"input": {"audio_url": url}})
        error = result["error"]
    else:
        module._jobs["test"] = {"status": "QUEUED"}
        module._process_job("test", module.TranscriptionJobInput(audio_url=url))
        assert module._jobs["test"]["status"] == "FAILED"
        error = module._jobs["test"]["error"]
    assert "secret=hidden" not in error
    assert created and not __import__("os").path.exists(created[0])
    sys.modules.pop("src." + entrypoint, None)


def test_deadline_interrupts_stalled_headers(service, tmp_path):
    destination = tmp_path / "audio"
    start = time.monotonic()
    with pytest.raises(AudioDownloadError, match="deadline"):
        download_audio(
            service[0] + "/slow-headers", str(destination), deadline_seconds=1.0, max_attempts=1
        )
    assert service[1].headers_started.is_set()
    assert time.monotonic() - start < 1.5
    assert not destination.exists()


def test_cancellation_interrupts_stalled_headers(service, tmp_path):
    destination = tmp_path / "audio"
    stop = threading.Event()

    def cancel_after_headers():
        if service[1].headers_started.wait(3):
            stop.set()

    timer = threading.Thread(target=cancel_after_headers, daemon=True)
    timer.start()
    start = time.monotonic()
    try:
        with pytest.raises(AudioDownloadError, match="cancel"):
            download_audio(
                service[0] + "/slow-headers",
                str(destination),
                deadline_seconds=3,
                max_attempts=1,
                cancelled=stop.is_set,
            )
    finally:
        timer.join(timeout=3)
    assert service[1].headers_started.is_set()
    assert time.monotonic() - start < 1.5
    assert not destination.exists()


def test_preserves_signed_url_without_starting_an_interpreter(service, tmp_path, monkeypatch):
    def reject_process(*args, **kwargs):
        pytest.fail("A download should not start another interpreter")

    monkeypatch.setattr(subprocess, "Popen", reject_process)
    path = "/exact?sig=abc%2Fdef%2B%3D&expires=123"
    download_audio(service[0] + path, tmp_path / "audio")
    assert service[1].last_path == path


def test_stalled_resolver_does_not_block_deadline(tmp_path, monkeypatch):
    resolving = threading.Event()
    release = threading.Event()

    async def slow_dns(*args, **kwargs):
        resolving.set()
        await asyncio.to_thread(release.wait, 3)
        raise OSError("resolver stopped")

    monkeypatch.setattr(aiohttp.resolver.DefaultResolver, "resolve", slow_dns)
    destination = tmp_path / "audio"
    start = time.monotonic()
    try:
        with pytest.raises(AudioDownloadError, match="deadline"):
            download_audio("http://offline.invalid/slow", destination, deadline_seconds=0.3)
        assert resolving.is_set()
        assert time.monotonic() - start < 1.5
        assert not destination.exists()
    finally:
        release.set()


def test_synchronous_call_from_running_event_loop(service, tmp_path):
    destination = tmp_path / "audio"

    async def execute():
        download_audio(service[0] + "/normal", str(destination), max_bytes=1024 * 1024)

    asyncio.run(execute())
    assert destination.stat().st_size == 1024 * 1024
