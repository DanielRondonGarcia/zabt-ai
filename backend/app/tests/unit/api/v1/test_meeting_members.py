# SPDX-License-Identifier: AGPL-3.0-only
from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.api import deps
from app.models import Group, GroupMembership, Meeting, MeetingMembership, TranscriptSegment, User
from app.services import base as base_module, group as group_module, meeting as meeting_module


@compiles(JSONB, "sqlite")
def sqlite_jsonb(element, compiler, **kw):
    return "JSON"


@pytest.fixture
def client(monkeypatch) -> Iterator[TestClient]:
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )

    @event.listens_for(engine, "connect")
    def add_translate(dbapi_connection, _):
        dbapi_connection.create_function(
            "translate", 3, lambda value, src, dst: value.translate(str.maketrans(src, dst))
        )

    SQLModel.metadata.create_all(
        engine,
        tables=[
            User.__table__,
            Group.__table__,
            GroupMembership.__table__,
            Meeting.__table__,
            MeetingMembership.__table__,
            TranscriptSegment.__table__,
        ],
    )
    with Session(engine) as session:
        session.add_all(
            [
                User(id=1, email="owner@example.com"),
                User(id=2, email="Viewer@example.com"),
                User(id=3, email="disabled@example.com", is_active=False),
                Group(id=1, name="Group", owner_id=1),
                Meeting(id=1, title="Shared meeting", owner_id=1, group_id=1, status="completed"),
                Meeting(id=2, title="Sibling meeting", owner_id=1, group_id=1, status="completed"),
                Meeting(id=3, title="Ungrouped", owner_id=1, status="completed"),
            ]
        )
        session.commit()
    for module in (base_module, group_module, meeting_module):
        monkeypatch.setattr(module, "engine", engine)
    from app.api.v1.endpoints import meetings

    monkeypatch.setattr(meetings, "engine", engine)
    monkeypatch.setattr(meetings.intelligence_service, "get_highlights", lambda *args: [])
    app = FastAPI()
    app.include_router(meetings.router, prefix="/meetings")
    state = {"id": 1}
    app.dependency_overrides[deps.get_current_active_user] = lambda: User(
        id=state["id"], email="x@example.com"
    )

    def get_db():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[deps.get_db] = get_db
    with TestClient(app) as test_client:
        test_client.state = state
        yield test_client
    engine.dispose()


def test_direct_membership_lifecycle_and_isolation(client):
    path = "/meetings/1/members"
    assert (
        client.put(path, json={"email": "disabled@example.com", "role": "viewer"}).status_code
        == 404
    )
    assert (
        client.put(path, json={"email": "missing@example.com", "role": "viewer"}).status_code == 404
    )
    assert (
        client.put(path, json={"email": "viewer@example.com", "role": "owner"}).status_code == 422
    )
    assert (
        client.put(path, json={"email": "owner@example.com", "role": "viewer"}).status_code == 400
    )
    response = client.put(path, json={"email": "viewer@EXAMPLE.com", "role": "viewer"})
    assert response.status_code == 200, response.text
    assert response.json() == {"user_id": 2, "email": "Viewer@example.com", "role": "viewer"}
    assert client.get(path).json() == [response.json()]
    client.state["id"] = 2
    assert client.get(path).status_code == 403
    assert (
        client.put(path, json={"email": "owner@example.com", "role": "editor"}).status_code == 403
    )
    assert client.delete(path + "/2").status_code == 403
    detail = client.get("/meetings/1")
    assert detail.status_code == 200, detail.text
    assert detail.json()["shared_with_me"] is True
    assert detail.json()["can_edit_content"] is False
    assert client.patch("/meetings/1/summary", json={"summary_text": "Denied"}).status_code == 403
    assert client.post("/meetings/1/summarize").status_code == 403
    assert client.get("/meetings/2").status_code in (403, 404)
    assert client.get("/meetings/", params={"group_id": 1}).status_code == 403
    listing = client.get("/meetings/", params={"q": "meeting"})
    assert [row["id"] for row in listing.json()] == [1]
    client.state["id"] = 1
    assert (
        client.put(path, json={"email": "viewer@example.com", "role": "editor"}).json()["role"]
        == "editor"
    )
    client.state["id"] = 2
    detail = client.get("/meetings/1").json()
    assert detail["can_edit_content"] is True
    assert detail["can_edit"] is False and detail["can_reprocess"] is False
    assert client.post("/meetings/1/summarize").status_code == 403
    assert client.post("/meetings/1/reprocess").status_code == 403
    assert client.delete("/meetings/1").status_code == 404
    client.state["id"] = 1
    assert client.delete(path + "/2").status_code == 204
    client.state["id"] = 2
    assert client.get("/meetings/1").status_code in (403, 404)


def test_direct_ungrouped_access_and_summary_edit(client, monkeypatch):
    assert (
        client.put(
            "/meetings/3/members", json={"email": "viewer@example.com", "role": "editor"}
        ).status_code
        == 200
    )
    client.state["id"] = 2
    monkeypatch.setattr(meeting_module.meeting_service, "_enqueue_embedding", lambda meeting: None)
    response = client.patch("/meetings/3/summary", json={"summary_text": "Updated"})
    assert response.status_code == 200, response.text
    assert client.get("/meetings/3").json()["summary_text"] == "Updated"


def test_group_rights_are_independent_of_direct_grant(client):
    engine = meeting_module.engine
    with Session(engine) as session:
        session.add(GroupMembership(group_id=1, user_id=2, role="editor"))
        session.commit()
    client.state["id"] = 2
    detail = client.get("/meetings/2")
    assert detail.status_code == 200
    assert detail.json()["can_edit"] is True
    assert detail.json()["can_edit_content"] is True
    assert detail.json()["shared_with_me"] is False
    assert detail.json()["can_manage_access"] is False
    assert client.get("/meetings/", params={"group_id": 1}).status_code == 200
    client.state["id"] = 1
    assert (
        client.put(
            "/meetings/1/members", json={"email": "viewer@example.com", "role": "viewer"}
        ).status_code
        == 200
    )
    client.state["id"] = 2
    assert client.get("/meetings/1").json()["can_edit_content"] is True
    client.state["id"] = 1
    assert client.delete("/meetings/1/members/2").status_code == 204
    client.state["id"] = 2
    assert client.get("/meetings/1").status_code == 200


def test_listing_uses_one_query_even_with_multiple_grants(client):
    for meeting_id in (1, 3):
        response = client.put(
            f"/meetings/{meeting_id}/members",
            json={"email": "viewer@example.com", "role": "editor"},
        )
        assert response.status_code == 200
    client.state["id"] = 2
    queries = []
    engine = meeting_module.engine

    def count_query(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement)

    event.listen(engine, "before_cursor_execute", count_query)
    try:
        response = client.get("/meetings/")
    finally:
        event.remove(engine, "before_cursor_execute", count_query)
    assert response.status_code == 200
    assert {row["id"] for row in response.json()} == {1, 3}
    assert all(row["shared_with_me"] and row["can_edit_content"] for row in response.json())
    assert len(queries) == 1


def test_private_meeting_chat_rechecks_direct_grant(client, monkeypatch):
    from types import SimpleNamespace
    from sqlmodel import select
    from app.models.ai_chat import AIChatConversation, AIChatMessage
    from app.api.v1.endpoints import ai_chat
    from app.services import retrieval as rm
    from app.services.ai_chat import AIChatService
    from app.services.ai_chat_conversations import AIChatConversationService

    engine = meeting_module.engine
    SQLModel.metadata.create_all(
        engine, tables=[AIChatConversation.__table__, AIChatMessage.__table__]
    )
    repo = AIChatConversationService(session_factory=lambda: Session(engine))
    service = AIChatService(conversation_service=repo, retrieval_service=rm.GroupRetrievalService())
    monkeypatch.setattr(service, "_complete", lambda *a: "synthetic answer")
    monkeypatch.setattr(ai_chat, "ai_chat_conversation_service", repo)
    monkeypatch.setattr(ai_chat, "ai_chat_service", service)
    monkeypatch.setattr(rm.settings, "INDEXING_ENABLED", True)
    monkeypatch.setattr(
        rm, "get_embedding_provider", lambda: SimpleNamespace(embed=lambda _: [[1.0]])
    )

    def search(*a, **kw):
        mid = kw["meeting_id"]
        return [
            {
                "payload": {
                    "meeting_id": mid,
                    "kind": "transcript",
                    "chunk_index": 0,
                    "text": "synthetic evidence",
                },
                "score": 1.0,
            }
        ]

    monkeypatch.setattr(rm, "get_vector_store", lambda: SimpleNamespace(search_filtered=search))
    client.app.include_router(ai_chat.router, prefix="/ai-chat")

    def snapshot():
        with Session(engine) as s:
            return tuple(
                tuple(row.model_dump() for row in s.exec(select(model)).all())
                for model in (Meeting, MeetingMembership, AIChatConversation, AIChatMessage)
            )

    assert (
        client.put(
            "/meetings/3/members", json={"email": "viewer@example.com", "role": "viewer"}
        ).status_code
        == 200
    )
    client.state["id"] = 2
    assert client.get("/meetings/3").status_code == 200
    before = snapshot()
    assert (
        client.patch("/meetings/3/summary", json={"summary_text": "forbidden"}).status_code == 403
    )
    assert snapshot() == before
    response = client.post("/ai-chat/", json={"meeting_id": 3, "message": "What happened?"})
    assert response.status_code == 200, response.text
    cid = response.json()["conversation_id"]
    assert response.json()["meeting_id"] == 3
    assert client.get("/ai-chat/conversations", params={"meeting_id": 3}).json()[0]["id"] == cid
    client.state["id"] = 1
    assert client.get("/ai-chat/conversations", params={"meeting_id": 3}).json() == []
    before = snapshot()
    assert client.get(f"/ai-chat/conversations/{cid}").status_code == 403
    assert client.delete(f"/ai-chat/conversations/{cid}").status_code == 403
    assert snapshot() == before
    assert client.delete("/meetings/3/members/2").status_code == 204
    client.state["id"] = 2
    before = snapshot()
    assert client.get(f"/ai-chat/conversations/{cid}").status_code == 404
    assert client.get("/ai-chat/conversations", params={"meeting_id": 3}).status_code == 404
    assert (
        client.post(
            "/ai-chat/", json={"meeting_id": 3, "message": "again", "conversation_id": cid}
        ).status_code
        == 404
    )
    assert client.delete(f"/ai-chat/conversations/{cid}").status_code == 404
    assert snapshot() == before
    client.app.dependency_overrides[deps.get_current_active_user] = lambda: User(
        id=2, email="x@example.com", is_admin=True, is_superuser=True
    )
    before = snapshot()
    assert (
        client.put(
            "/meetings/3/members", json={"email": "viewer@example.com", "role": "editor"}
        ).status_code
        == 403
    )
    assert snapshot() == before
