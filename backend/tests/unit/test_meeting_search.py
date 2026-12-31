# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the public listing service on a disposable database."""

from datetime import datetime, timedelta

import pytest
from sqlalchemy import event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlmodel import Session, create_engine

from app.models import Group, GroupMembership, Meeting, MeetingMembership
from app.services import meeting as service


@compiles(JSONB, "sqlite")
def compile_jsonb(_type, _compiler, **_kwargs):
    return "JSON"


@pytest.fixture
def listing(monkeypatch):
    db = create_engine("sqlite://")

    @event.listens_for(db, "connect")
    def sqlite_functions(connection, _):
        connection.create_function("translate", 3, lambda s, a, b: s.translate(str.maketrans(a, b)))

    for model in (Group, GroupMembership, Meeting, MeetingMembership):
        model.__table__.create(db)
    monkeypatch.setattr(service, "engine", db)
    with Session(db) as session:
        session.add_all(
            [
                Meeting(
                    id=1,
                    owner_id=1,
                    title="REQ115498 - Auditoría",
                    group_id=7,
                    summary_text="x" * 400 + " vulnerabilidad crítica SOAP",
                ),
                Meeting(id=2, owner_id=2, title="Seguridad SOAP", group_id=8),
                Meeting(id=3, owner_id=1, title="Seguridad SOAP", group_id=7),
                Meeting(id=4, owner_id=1, title="Informe", description="Seguridad SOAP"),
                *[
                    Meeting(
                        id=i,
                        owner_id=1,
                        title=f"Daily {i}",
                        created_at=datetime(2030, 1, 1) + timedelta(days=i),
                    )
                    for i in range(5, 12)
                ],
            ]
        )
        session.commit()
    yield service.MeetingService().get_meetings
    db.dispose()


def test_search_ranks_before_pagination_and_keeps_scope(listing):
    rows = listing(1, q="seguridad SOAP")
    assert rows[0].id == 3
    assert {row.id for row in rows} == {1, 3, 4}
    assert [row.id for row in listing(1, skip=1, limit=2, q="seguridad SOAP")] == [
        row.id for row in rows[1:]
    ]
    assert {row.id for row in listing(1, group_id=7, q="security SOAP")} == {1, 3}
    assert [row.id for row in listing(1, q="reuniones sobre seguridad de SOAP")] == [
        row.id for row in rows
    ]
    assert [row.id for row in listing(1, q="115498 auditoria")] == [1]
    assert listing(1, q="seguridad inexistente") == []
    assert listing(1, q="%_") == []


def test_normal_feed_and_preview_are_preserved(listing):
    assert [row.id for row in listing(1, limit=5)] == [11, 10, 9, 8, 7]
    assert [row.id for row in listing(1, limit=1, q="  ")] == [11]
    assert listing(1, q="critica")[0].summary_text == "x" * 300
