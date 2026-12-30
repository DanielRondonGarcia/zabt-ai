# SPDX-License-Identifier: AGPL-3.0-only
import asyncio
from datetime import datetime
from uuid import UUID

import httpx
import pytest
from sqlalchemy import event
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.dialects.postgresql import JSONB
from sqlmodel import Session, create_engine, select
from sqlalchemy.pool import StaticPool

from app.models.bot_job import BotJob, BotJobStatus
from app.models.calendar_event import BotStatus, CalendarEvent
from app.services import bot_orchestration as module


@compiles(JSONB, "sqlite")
def compile_jsonb(_type, _compiler, **_kw):
    return "JSON"


@pytest.fixture
def dispatch_db(monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    CalendarEvent.__table__.create(engine)
    BotJob.__table__.create(engine)
    monkeypatch.setattr(module, "engine", engine)
    with Session(engine) as session:
        item = CalendarEvent(
            user_id=1,
            integration_id=1,
            provider="google",
            external_event_id="x",
            title="x",
            start_time=datetime.utcnow(),
            end_time=datetime.utcnow(),
            join_url="https://example.test",
            auto_join=True,
        )
        session.add(item)
        session.commit()
        session.refresh(item)
        yield engine, item
    engine.dispose()


@pytest.mark.asyncio
async def test_duplicate_dispatch_claims_once_and_preserves_worker_id(dispatch_db, monkeypatch):
    engine, item = dispatch_db
    calls = []
    commits = []
    event.listen(engine, "commit", lambda _conn: commits.append(1))

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, json):
            calls.append(json)
            await asyncio.sleep(0)
            return httpx.Response(
                200,
                json={"id": "real-worker-job", "status": "queued"},
                request=httpx.Request("POST", url),
            )

    monkeypatch.setattr(module.httpx, "AsyncClient", Client)
    results = await asyncio.gather(
        module.BotOrchestrationService().dispatch_bot(item),
        module.BotOrchestrationService().dispatch_bot(item),
        return_exceptions=True,
    )
    with Session(engine) as session:
        jobs = session.exec(select(BotJob)).all()
        state = session.get(CalendarEvent, item.id).bot_status
    print(f"BENCH duplicate posts={len(calls)} jobs={len(jobs)} commits={len(commits)}")
    assert len(calls) == 1
    assert len(jobs) == 1
    assert jobs[0].worker_instance_id == "real-worker-job"
    assert state == BotStatus.SCHEDULED


@pytest.mark.asyncio
async def test_ambiguous_delivery_keeps_job_and_event_reserved(dispatch_db, monkeypatch):
    engine, item = dispatch_db
    sent = {}

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, json):
            sent.update(json)
            raise httpx.ReadTimeout("response lost")

    monkeypatch.setattr(module.httpx, "AsyncClient", Client)
    with pytest.raises(httpx.ReadTimeout):
        await module.BotOrchestrationService().dispatch_bot(item)
    with Session(engine) as session:
        job = session.exec(select(BotJob)).one()
        event_obj = session.get(CalendarEvent, item.id)
        assert job.status == BotJobStatus.QUEUED
        assert UUID(sent["dispatch_id"]).version == 4
        assert job.worker_instance_id == sent["dispatch_id"]
        assert job.error_message
        assert event_obj.bot_status == BotStatus.SCHEDULED


@pytest.mark.asyncio
async def test_definite_connection_failure_allows_retry(dispatch_db, monkeypatch):
    engine, item = dispatch_db

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, json):
            raise httpx.ConnectError("not connected")

    monkeypatch.setattr(module.httpx, "AsyncClient", Client)
    with pytest.raises(httpx.ConnectError):
        await module.BotOrchestrationService().dispatch_bot(item)
    with Session(engine) as session:
        assert session.exec(select(BotJob)).one().status == BotJobStatus.FAILED
        assert session.get(CalendarEvent, item.id).bot_status == BotStatus.IDLE
