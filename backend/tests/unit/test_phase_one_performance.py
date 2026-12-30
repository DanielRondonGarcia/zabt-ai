# SPDX-License-Identifier: AGPL-3.0-only
"""Isolated service regression and repeatable microbenchmark; use --noconftest."""

import os
import statistics
import time
from datetime import datetime
from unittest.mock import patch

import pytest
from sqlalchemy import event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlmodel import Session, create_engine

with patch.dict(
    os.environ, {"DATABASE_URL": "sqlite://", "EMBEDDING_API_KEY": "isolated-test-key"}
):
    from app.models import Meeting
    from app.services import base, meeting as meeting_module


@compiles(JSONB, "sqlite")
def _sqlite_jsonb(_type, _compiler, **_kwargs):
    return "JSON"


@pytest.fixture
def isolated(monkeypatch):
    engine = create_engine("sqlite://")
    Meeting.__table__.create(engine)
    monkeypatch.setattr(base, "engine", engine)
    monkeypatch.setattr(meeting_module, "engine", engine)
    service = meeting_module.MeetingService()
    monkeypatch.setattr(service, "on_before_action", lambda *a, **k: None)
    monkeypatch.setattr(service, "on_after_action", lambda *a, **k: None)
    published = []
    monkeypatch.setattr(service, "_publish_sub_status", lambda *args: published.append(args))
    with Session(engine) as session:
        session.add_all(
            [
                Meeting(title="active", owner_id=1, source_type="youtube", status="queued")
                for _ in range(1000)
            ]
            + [
                Meeting(title="processing", owner_id=1, source_type="youtube", status="processing"),
                Meeting(title="done", owner_id=1, source_type="youtube", status="completed"),
                Meeting(title="other", owner_id=2, source_type="youtube", status="queued"),
                Meeting(title="upload", owner_id=1, source_type="upload", status="queued"),
            ]
        )
        session.commit()
    yield engine, service, published
    engine.dispose()


def test_count_uses_database_aggregation_and_preserves_filters(isolated):
    engine, service, _ = isolated
    statements = []
    event.listen(
        engine, "before_cursor_execute", lambda c, cur, sql, p, ctx, many: statements.append(sql)
    )
    assert service.count_active_youtube(1) == 1001
    assert service.count_active_youtube(2) == 1
    assert service.count_active_youtube(999) == 0
    assert all("count(" in sql.lower() for sql in statements)


@pytest.mark.parametrize("for_user", [False, True])
def test_substatus_uses_single_write_and_preserves_heartbeat(isolated, for_user):
    engine, service, published = isolated
    writes, commits = [], []
    event.listen(
        engine,
        "before_cursor_execute",
        lambda c, cur, sql, p, ctx, many: (
            writes.append(sql) if sql.lstrip().upper().startswith("UPDATE") else None
        ),
    )
    event.listen(engine, "commit", lambda conn: commits.append(1))
    before = datetime.utcnow()
    if for_user:
        result = service.update_sub_status_for_user(1, 1, "transcribing")
    else:
        result = service.update_sub_status(1, "transcribing")
    assert result.status == "processing" and result.sub_status == "transcribing"
    assert result.processing_heartbeat_at >= before
    assert len(writes) == 1 and len(commits) == 1
    assert published == [(1, "transcribing")]
    with Session(engine) as session:
        row = session.get(Meeting, 1)
        assert row.processing_heartbeat_at >= before
        assert row.sub_status == "transcribing"


def test_status_nonprocessing_and_missing_behavior(isolated):
    engine, service, published = isolated
    assert service.update_sub_status(999999, "x") is None
    result = service.update_sub_status(1, "failed-stage", "failed")
    assert result.status == "failed" and result.processing_heartbeat_at is None
    assert published == [(1, "failed-stage")]
    with pytest.raises(ValueError):
        service.update_status(1, "completed")


@pytest.mark.parametrize("for_user", [False, True])
def test_queued_substatus_preserves_existing_heartbeat_policy(isolated, for_user):
    engine, service, published = isolated
    before = datetime.utcnow()
    if for_user:
        result = service.update_sub_status_for_user(1, 1, "waiting", "queued")
        assert result.processing_heartbeat_at >= before
    else:
        result = service.update_sub_status(1, "waiting", "queued")
        assert result.processing_heartbeat_at is None
    assert result.status == "queued"
    assert published == [(1, "waiting")]


def test_authorized_status_still_rejects_non_owner(isolated):
    from fastapi import HTTPException

    _, service, published = isolated
    with pytest.raises(HTTPException) as error:
        service.update_sub_status_for_user(1, 2, "transcribing")
    assert error.value.status_code == 403
    assert not published


def test_service_microbenchmark(isolated):
    engine, service, _ = isolated
    statements, commits = [], []
    event.listen(
        engine, "before_cursor_execute", lambda c, cur, sql, p, ctx, many: statements.append(sql)
    )
    event.listen(engine, "commit", lambda conn: commits.append(1))
    count_times, update_times = [], []
    for _ in range(7):
        start = time.perf_counter()
        for _ in range(20):
            assert service.count_active_youtube(1) == 1001
        count_times.append((time.perf_counter() - start) * 1000)
    count_statements = len(statements)
    statements.clear()
    for _ in range(7):
        start = time.perf_counter()
        for _ in range(20):
            service.update_sub_status(1, "transcribing")
        update_times.append((time.perf_counter() - start) * 1000)
    print(
        f"BENCH count 20 calls median_ms={statistics.median(count_times):.3f} statements={count_statements}; substatus 20 calls median_ms={statistics.median(update_times):.3f} statements={len(statements)} commits={len(commits)}"
    )
