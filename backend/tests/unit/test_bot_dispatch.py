# SPDX-License-Identifier: AGPL-3.0-only
import asyncio
import sys
from types import SimpleNamespace
from datetime import datetime
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import event
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.dialects.postgresql import JSONB
from sqlmodel import Session, create_engine, select
from sqlalchemy.pool import StaticPool

from app.models import Meeting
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
async def test_early_callback_is_not_overwritten_by_post_response(dispatch_db, monkeypatch):
    engine, item = dispatch_db
    service = module.BotOrchestrationService()

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, json):
            service.handle_callback({"bot_job_id": json["bot_job_id"], "status": "completed"})
            return httpx.Response(
                200,
                json={"id": "worker-id", "status": "queued"},
                request=httpx.Request("POST", url),
            )

    monkeypatch.setattr(module.httpx, "AsyncClient", Client)
    job = await service.dispatch_bot(item)
    with Session(engine) as session:
        assert job.status == BotJobStatus.COMPLETED
        assert job.worker_instance_id == "worker-id"
        assert session.get(CalendarEvent, item.id).bot_status == BotStatus.COMPLETED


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


@pytest.mark.asyncio
async def test_reconcile_uncertain_without_reposting(dispatch_db, monkeypatch):
    engine, item = dispatch_db
    dispatch_id = str(uuid4())
    with Session(engine) as session:
        job = BotJob(
            calendar_event_id=item.id,
            join_url=item.join_url,
            status=BotJobStatus.QUEUED,
            worker_instance_id=dispatch_id,
        )
        session.add(job)
        session.commit()
        session.refresh(job)
        job_id = job.id

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def get(self, url):
            assert url.endswith("/jobs/" + dispatch_id)
            return httpx.Response(
                200,
                json={"id": dispatch_id, "status": "recording"},
                request=httpx.Request("GET", url),
            )

    monkeypatch.setattr(module.httpx, "AsyncClient", Client)
    await module.BotOrchestrationService().reconcile_dispatch(job_id)
    with Session(engine) as session:
        job = session.get(BotJob, job_id)
        assert job.status == BotJobStatus.JOINING
        assert job.worker_instance_id == dispatch_id


@pytest.mark.asyncio
async def test_missing_worker_record_never_reposts_or_releases_claim(dispatch_db, monkeypatch):
    engine, item = dispatch_db
    with Session(engine) as session:
        event_obj = session.get(CalendarEvent, item.id)
        event_obj.bot_status = BotStatus.SCHEDULED
        job = BotJob(
            calendar_event_id=item.id,
            join_url=item.join_url,
            status=BotJobStatus.QUEUED,
            error_message="Delivery uncertain",
            worker_instance_id=str(uuid4()),
        )
        session.add(job)
        session.commit()
        session.refresh(job)
        job_id = job.id

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def get(self, url):
            return httpx.Response(
                200, json={"status": "not_found"}, request=httpx.Request("GET", url)
            )

    monkeypatch.setattr(module.httpx, "AsyncClient", Client)
    await module.BotOrchestrationService().reconcile_dispatch(job_id)
    with Session(engine) as session:
        assert session.get(CalendarEvent, item.id).bot_status == BotStatus.SCHEDULED
        assert session.get(BotJob, job_id).status == BotJobStatus.QUEUED


def test_duplicate_callbacks_have_one_terminal_effect(dispatch_db, monkeypatch):
    engine, item = dispatch_db
    Meeting.__table__.create(engine)
    with Session(engine) as session:
        job = BotJob(calendar_event_id=item.id, join_url=item.join_url, status=BotJobStatus.JOINING)
        session.add(job)
        session.commit()
        session.refresh(job)
        job_id = job.id
    calls = []
    service = module.BotOrchestrationService()
    monkeypatch.setitem(sys.modules, "app.worker", SimpleNamespace(dispatch_pipeline=calls.append))
    commits = []
    event.listen(engine, "commit", lambda conn: commits.append(1))
    payload = {
        "bot_job_id": job_id,
        "event_id": item.id,
        "status": "completed",
        "audio_url": "recording",
    }
    service.handle_callback(payload)
    service.handle_callback(payload)
    service.handle_callback({**payload, "audio_url": "replacement"})
    service.handle_callback({**payload, "status": "failed", "error_message": "late failure"})
    assert len(commits) == 1
    with Session(engine) as session:
        meeting = session.exec(select(Meeting)).one()
        assert calls == [meeting.id]
        assert (meeting.file_path, meeting.owner_id) == ("recording", item.user_id)
        assert session.get(BotJob, job_id).status == BotJobStatus.COMPLETED
        calendar_event = session.get(CalendarEvent, item.id)
        assert calendar_event.meeting_id == meeting.id
        assert calendar_event.bot_status == BotStatus.COMPLETED


def test_failed_meeting_insert_leaves_callback_retryable(dispatch_db):
    engine, item = dispatch_db
    with Session(engine) as session:
        job = BotJob(calendar_event_id=item.id, join_url=item.join_url, status=BotJobStatus.JOINING)
        session.add(job)
        session.commit()
        session.refresh(job)
        job_id = job.id

    def interrupt_insert(_conn, _cursor, sql, *args):
        if sql.lower().startswith("insert into meeting"):
            raise RuntimeError("simulated insert failure")

    event.listen(engine, "before_cursor_execute", interrupt_insert)
    service = module.BotOrchestrationService()
    with pytest.raises(RuntimeError, match="simulated insert failure"):
        service.handle_callback(
            {"bot_job_id": job_id, "status": "completed", "audio_url": "recording"}
        )
    with Session(engine) as session:
        assert session.get(BotJob, job_id).status == BotJobStatus.JOINING
        assert session.get(CalendarEvent, item.id).meeting_id is None


@pytest.mark.asyncio
async def test_reconcile_rejects_result_for_another_job(dispatch_db, monkeypatch):
    engine, item = dispatch_db
    dispatch_id = str(uuid4())
    with Session(engine) as session:
        job = BotJob(
            calendar_event_id=item.id,
            join_url=item.join_url,
            status=BotJobStatus.QUEUED,
            worker_instance_id=dispatch_id,
        )
        session.add(job)
        session.commit()
        session.refresh(job)
        job_id = job.id

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def get(self, url):
            return httpx.Response(
                200,
                json={
                    "id": dispatch_id,
                    "status": "completed",
                    "result": {
                        "bot_job_id": job_id + 1,
                        "event_id": item.id,
                        "status": "completed",
                    },
                },
                request=httpx.Request("GET", url),
            )

    monkeypatch.setattr(module.httpx, "AsyncClient", Client)
    callbacks = []
    service = module.BotOrchestrationService()
    monkeypatch.setattr(service, "handle_callback", callbacks.append)
    await service.reconcile_dispatch(job_id)
    assert callbacks == []


def test_scheduler_dispatches_before_bounded_stale_reconciliation(dispatch_db, monkeypatch):
    import ast
    import logging
    from datetime import timedelta
    from pathlib import Path
    from sqlalchemy import inspect

    engine, item = dispatch_db
    now = datetime.utcnow()
    with Session(engine) as session:
        for i in range(12):
            ev = CalendarEvent(
                user_id=1,
                integration_id=1,
                provider="google",
                external_event_id=str(i),
                title="old",
                start_time=now,
                end_time=now,
                join_url="https://example.test",
                auto_join=True,
                bot_status=BotStatus.SCHEDULED,
            )
            session.add(ev)
            session.flush()
            session.add(
                BotJob(
                    calendar_event_id=ev.id,
                    join_url=ev.join_url,
                    status=BotJobStatus.QUEUED,
                    updated_at=now - timedelta(minutes=2),
                )
            )
        session.commit()
    actions = []
    service = module.bot_orchestration_service

    async def dispatch(event):
        assert inspect(event).detached
        actions.append(("dispatch", event.id))

    async def reconcile(job_id):
        actions.append(("reconcile", job_id))

    monkeypatch.setattr(service, "dispatch_bot", dispatch)
    monkeypatch.setattr(service, "reconcile_dispatch", reconcile)
    source = (Path(__file__).resolve().parents[2] / "app/worker.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    fn = next(
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "dispatch_meeting_bots"
    )
    fn.decorator_list = []
    namespace = {
        "Session": Session,
        "engine": engine,
        "select": select,
        "logger": logging.getLogger("test"),
    }
    exec(compile(ast.Module(body=[fn], type_ignores=[]), "scheduler-test", "exec"), namespace)
    namespace["dispatch_meeting_bots"]()
    assert actions[0] == ("dispatch", item.id)
    assert len([x for x in actions if x[0] == "reconcile"]) == 10
