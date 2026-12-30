# SPDX-License-Identifier: AGPL-3.0-only
"""Bounded audio transfers shared by the synchronous GPU entrypoints."""

import asyncio
import logging
import os
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import aiohttp
from yarl import URL

logger = logging.getLogger(__name__)

# Match the web upload limit, even when the server omits Content-Length.
MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024
CHUNK_BYTES = 64 * 1024


class AudioDownloadError(RuntimeError):
    """Only expose safe messages: storage URLs may contain signed credentials."""


async def _transfer(
    url: URL, destination: Path, max_bytes: int, socket_timeout: float, max_attempts: int
) -> tuple[int, int]:
    timeout = aiohttp.ClientTimeout(total=None, connect=socket_timeout, sock_read=socket_timeout)
    async with aiohttp.ClientSession(
        timeout=timeout, auto_decompress=False, headers={"Accept-Encoding": "identity"}
    ) as client:
        for attempt in range(1, max_attempts + 1):
            try:
                async with client.get(url) as response:
                    if 200 <= response.status < 300:
                        if (response.content_length or 0) > max_bytes:
                            raise AudioDownloadError("Audio download exceeds size limit")
                        count = 0
                        with destination.open("wb") as output:
                            async for chunk in response.content.iter_chunked(CHUNK_BYTES):
                                count += len(chunk)
                                if count > max_bytes:
                                    raise AudioDownloadError("Audio download exceeds size limit")
                                output.write(chunk)
                        return count, attempt
                    if response.status != 429 and response.status < 500:
                        raise AudioDownloadError("Audio download HTTP error")
            except aiohttp.ClientSSLError:
                raise AudioDownloadError("Audio download TLS error") from None
            except (aiohttp.ClientConnectionError, aiohttp.ClientPayloadError, TimeoutError):
                pass  # Retry a transient failure, restarting the file from byte zero.
            if attempt < max_attempts:
                await asyncio.sleep(0.2 * 2 ** (attempt - 1))
    raise AudioDownloadError("Audio download failed after retries")


async def _bounded_transfer(
    url: URL,
    destination: Path,
    max_bytes: int,
    socket_timeout: float,
    max_attempts: int,
    deadline_seconds: float,
    cancelled: Callable[[], bool] | None,
) -> tuple[int, int]:
    async with asyncio.timeout(deadline_seconds):
        if cancelled and cancelled():
            raise AudioDownloadError("Audio download cancelled")
        task = asyncio.create_task(
            _transfer(url, destination, max_bytes, socket_timeout, max_attempts)
        )
        try:
            while cancelled and not task.done():
                if cancelled():
                    raise AudioDownloadError("Audio download cancelled")
                await asyncio.wait({task}, timeout=0.05)
            return await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)


def download_audio(
    url: str,
    destination: str | os.PathLike[str],
    *,
    max_bytes: int = MAX_AUDIO_BYTES,
    deadline_seconds: float = 900,
    socket_timeout: float = 10,
    max_attempts: int = 3,
    cancelled: Callable[[], bool] | None = None,
) -> None:
    """Stream to a worker-owned temporary file, cleaning it on any failure."""
    if min(max_bytes, deadline_seconds, socket_timeout, max_attempts) <= 0:
        raise ValueError("Download limits must be positive")

    started = time.monotonic()
    path = Path(destination)

    def run() -> tuple[int, int]:
        # Do not re-quote presigned paths or query parameters.
        target = URL(url, encoded=True)
        if target.scheme not in ("http", "https") or not target.raw_host:
            raise AudioDownloadError("Audio download requires HTTP or HTTPS")
        loop = asyncio.new_event_loop()
        try:
            return loop.run_until_complete(
                _bounded_transfer(
                    target,
                    path,
                    max_bytes,
                    socket_timeout,
                    max_attempts,
                    deadline_seconds,
                    cancelled,
                )
            )
        finally:
            # A cancelled system DNS lookup can outlive the transfer. Do not
            # wait for a resolver thread before releasing the GPU worker.
            loop.close()

    complete = False
    try:
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            count, attempts = run()
        else:
            # A synchronous serverless handler can be called from an active loop.
            with ThreadPoolExecutor(max_workers=1) as executor:
                count, attempts = executor.submit(run).result()
        complete = True
    except AudioDownloadError:
        raise
    except TimeoutError:
        raise AudioDownloadError("Audio download deadline exceeded") from None
    except Exception:
        raise AudioDownloadError("Audio download failed") from None
    finally:
        if not complete:
            path.unlink(missing_ok=True)
            logger.warning(
                "Audio download failed elapsed_ms=%.0f", (time.monotonic() - started) * 1000
            )

    logger.info(
        "Audio download succeeded bytes=%d attempts=%d elapsed_ms=%.0f",
        count,
        attempts,
        (time.monotonic() - started) * 1000,
    )
