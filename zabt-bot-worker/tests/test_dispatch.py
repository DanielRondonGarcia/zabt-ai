# SPDX-License-Identifier: AGPL-3.0-only
import sys
import types
import asyncio
from uuid import uuid4

import pytest
from fastapi import HTTPException
from src.models import BotJobInput


@pytest.fixture
def server(monkeypatch):
    import importlib

    browser = types.ModuleType("src.browser")
    browser.launch_browser = browser.join_teams_meeting = browser.wait_for_meeting_end = None
    storage = types.ModuleType("src.storage")
    storage.upload_audio = None
    monkeypatch.setitem(sys.modules, "src.browser", browser)
    monkeypatch.setitem(sys.modules, "src.storage", storage)
    monkeypatch.delitem(sys.modules, "src.server", raising=False)
    module = importlib.import_module("src.server")
    yield module
    sys.modules.pop("src.server", None)


@pytest.mark.asyncio
async def test_idempotency_and_lookup(monkeypatch, server):
    server._jobs.clear()
    launches = []

    async def run(job_id, input):
        launches.append(job_id)

    monkeypatch.setattr(server, "_run_job", run)
    dispatch_id = uuid4()
    payload = BotJobInput(
        join_url="https://example.test",
        event_id=1,
        callback_url="http://example.test",
        bot_job_id=42,
        dispatch_id=dispatch_id,
    )
    first, second = await asyncio.gather(server.create_job(payload), server.create_job(payload))
    await asyncio.sleep(0)
    print(f"BENCH worker submissions=2 launches={len(launches)}")
    assert first.id == second.id
    assert launches == [first.id]
    assert server.get_job_status(str(dispatch_id)).id == first.id
    assert server.get_job_status(str(dispatch_id)).status == "queued"
    with pytest.raises(HTTPException) as collision:
        await server.create_job(payload.model_copy(update={"bot_job_id": 43}))
    assert collision.value.status_code == 409
    with pytest.raises(HTTPException) as error:
        await server.create_job(payload.model_copy(update={"event_id": 2}))
    assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_legacy_jobs_without_id_remain_independent(monkeypatch, server):
    server._jobs.clear()

    async def run(*args):
        pass

    monkeypatch.setattr(server, "_run_job", run)
    payload = BotJobInput(
        join_url="https://example.test", event_id=1, callback_url="http://example.test"
    )
    first = await server.create_job(payload)
    second = await server.create_job(payload)
    assert first.id != second.id
