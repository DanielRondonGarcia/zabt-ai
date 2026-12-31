# SPDX-License-Identifier: AGPL-3.0-only
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api.v1.endpoints.ai_chat import AIChatRequest
from app.services.retrieval import GroupRetrievalService


def test_request_requires_exactly_one_scope():
    assert AIChatRequest(meeting_id=4, message="question").meeting_id == 4
    with pytest.raises(ValidationError):
        AIChatRequest(group_id=2, meeting_id=4, message="question")
    with pytest.raises(ValidationError):
        AIChatRequest(message="question")


def test_meeting_retrieval_filters_before_limit_and_rechecks(monkeypatch):
    from app.services import retrieval

    seen = {}
    monkeypatch.setattr(
        retrieval,
        "meeting_service",
        SimpleNamespace(
            get_meeting_for_access=lambda meeting_id, user_id: SimpleNamespace(
                segments=[SimpleNamespace(text="source", start_time=3.5)]
            )
        ),
    )
    monkeypatch.setattr(retrieval.settings, "INDEXING_ENABLED", True)
    monkeypatch.setattr(
        retrieval, "get_embedding_provider", lambda: SimpleNamespace(embed=lambda _: [[1.0]])
    )

    def search_filtered(vector, **kwargs):
        seen.update(kwargs)
        return [
            {
                "payload": {
                    "meeting_id": 4,
                    "kind": "transcript",
                    "chunk_index": 0,
                    "text": "source",
                },
                "score": 0.9,
            },
            {
                "payload": {
                    "meeting_id": 5,
                    "kind": "transcript",
                    "chunk_index": 1,
                    "text": "secret",
                },
                "score": 0.8,
            },
        ]

    monkeypatch.setattr(
        retrieval, "get_vector_store", lambda: SimpleNamespace(search_filtered=search_filtered)
    )
    result = GroupRetrievalService().search_meeting(
        meeting_id=4, user_id=1, query="question", limit=1
    )
    assert seen["meeting_id"] == 4 and seen["group_id"] is None and seen["limit"] == 1
    assert len(result) == 1 and result[0]["start_seconds"] == 3.5


def test_missing_meeting_denied_before_retrieval(monkeypatch):
    from app.services import retrieval

    monkeypatch.setattr(
        retrieval,
        "meeting_service",
        SimpleNamespace(get_meeting_for_access=lambda meeting_id, user_id: None),
    )
    with pytest.raises(HTTPException) as error:
        GroupRetrievalService().search_meeting(meeting_id=4, user_id=1, query="question")
    assert error.value.status_code == 404


def test_timestamp_only_when_segment_match_is_unambiguous(monkeypatch):
    from app.services import retrieval

    meeting = SimpleNamespace(
        segments=[SimpleNamespace(text="We agreed to launch Friday.", start_time=27.2)]
    )
    monkeypatch.setattr(
        retrieval, "meeting_service", SimpleNamespace(get_meeting_for_access=lambda *_: meeting)
    )
    monkeypatch.setattr(retrieval.settings, "INDEXING_ENABLED", True)
    monkeypatch.setattr(
        retrieval, "get_embedding_provider", lambda: SimpleNamespace(embed=lambda _: [[1.0]])
    )
    monkeypatch.setattr(
        retrieval,
        "get_vector_store",
        lambda: SimpleNamespace(
            search_filtered=lambda *_, **__: [
                {
                    "payload": {
                        "meeting_id": 4,
                        "kind": "transcript",
                        "chunk_index": 0,
                        "text": "We agreed to launch Friday.",
                    },
                    "score": 0.9,
                }
            ]
        ),
    )
    service = GroupRetrievalService()
    assert service.search_meeting(4, 1, "decision")[0]["start_seconds"] == 27.2
    # Index windows normally contain several utterances, not one exact segment.
    meeting.segments = [
        SimpleNamespace(text="launch Friday.", start_time=55.0),
        SimpleNamespace(text="We agreed to", start_time=27.2),
    ]
    assert service.search_meeting(4, 1, "decision")[0]["start_seconds"] == 27.2
    meeting.segments = [SimpleNamespace(text="We agreed to launch Friday.", start_time=27.2)]
    meeting.segments.append(SimpleNamespace(text="We agreed to launch Friday.", start_time=55.0))
    assert "start_seconds" not in service.search_meeting(4, 1, "decision")[0]


def test_meeting_conversation_private_revalidates_and_retains_timestamp():
    from sqlalchemy import create_engine
    from sqlalchemy.pool import StaticPool
    from sqlmodel import Session, SQLModel
    from app.models.ai_chat import AIChatConversation, AIChatMessage
    from app.services.ai_chat_conversations import AIChatConversationService

    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    SQLModel.metadata.create_all(
        engine, tables=[AIChatConversation.__table__, AIChatMessage.__table__]
    )
    access = SimpleNamespace(allowed=True)
    access.get_meeting_for_access = lambda meeting_id, user_id: object() if access.allowed else None
    repo = AIChatConversationService(
        session_factory=lambda: Session(engine), meeting_service=access
    )
    conversation = repo.create(1, None, "question", meeting_id=4)
    repo.append_turn(
        conversation.id,
        user_message="question",
        assistant_answer="answer",
        evidence_status="available",
        sources=[
            {
                "meeting_id": 4,
                "kind": "transcript",
                "chunk_index": 0,
                "score": 0.9,
                "text": "source",
                "start_seconds": 27.2,
            }
        ],
    )
    assert repo.list_for_meeting(1, 4)[0].meeting_id == 4
    assert repo.list_for_meeting(2, 4) == []
    assert repo.get_detail(conversation.id, 1).messages[1].sources[0].start_seconds == 27.2
    with pytest.raises(HTTPException) as wrong_user:
        repo.get_detail(conversation.id, 2)
    assert wrong_user.value.status_code == 403
    access.allowed = False
    for operation in (
        lambda: repo.get_owned(conversation.id, 1),
        lambda: repo.get_detail(conversation.id, 1),
        lambda: repo.delete(conversation.id, 1),
        lambda: repo.list_for_meeting(1, 4),
    ):
        with pytest.raises(HTTPException) as revoked:
            operation()
        assert revoked.value.status_code == 404


def test_chat_meeting_scope_persists_and_rejects_wrong_conversation(monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.pool import StaticPool
    from sqlmodel import Session, SQLModel
    from app.models.ai_chat import AIChatConversation, AIChatMessage
    from app.services.ai_chat import AIChatService
    from app.services.ai_chat_conversations import AIChatConversationService

    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    SQLModel.metadata.create_all(
        engine, tables=[AIChatConversation.__table__, AIChatMessage.__table__]
    )
    allowed = SimpleNamespace(get_meeting_for_access=lambda *_: object())
    repo = AIChatConversationService(
        session_factory=lambda: Session(engine), meeting_service=allowed
    )
    retrieval = SimpleNamespace(
        search_meeting=lambda **_: [
            {
                "meeting_id": 7,
                "kind": "transcript",
                "chunk_index": 0,
                "score": 1.0,
                "text": "meeting seven",
                "start_seconds": 4.0,
            },
            {
                "meeting_id": 8,
                "kind": "transcript",
                "chunk_index": 0,
                "score": 1.0,
                "text": "private sibling",
            },
        ]
    )
    service = AIChatService(retrieval_service=retrieval, conversation_service=repo)
    monkeypatch.setattr(service, "_complete", lambda *args: "answer")
    result = service.chat(meeting_id=7, user_id=1, message="What happened?")
    assert result["meeting_id"] == 7 and len(result["sources"]) == 1
    assert repo.get_detail(result["conversation_id"], 1).messages[1].sources[0].start_seconds == 4.0
    with pytest.raises(HTTPException) as mismatch:
        service.chat(
            meeting_id=8, user_id=1, message="question", conversation_id=result["conversation_id"]
        )
    assert mismatch.value.status_code == 409
    with pytest.raises(HTTPException) as other_owner:
        service.chat(
            meeting_id=7, user_id=2, message="question", conversation_id=result["conversation_id"]
        )
    assert other_owner.value.status_code == 403


def test_qdrant_applies_meeting_filter_before_top_k():
    from qdrant_client import QdrantClient
    from qdrant_client.http import models
    from app.services.vector_store import QdrantVectorStoreClient

    client = QdrantClient(":memory:")
    store = QdrantVectorStoreClient(client=client)
    client.create_collection(
        store.active_collection,
        vectors_config=models.VectorParams(size=2, distance=models.Distance.COSINE),
    )
    store._collection_ready = True
    client.upsert(
        store.active_collection,
        points=[
            models.PointStruct(
                id=1, vector=[1.0, 0.0], payload={"meeting_id": 8, "text": "sibling"}
            ),
            models.PointStruct(
                id=2, vector=[0.8, 0.6], payload={"meeting_id": 7, "text": "selected"}
            ),
        ],
    )
    results = store.search_filtered([1.0, 0.0], meeting_id=7, limit=1)
    assert len(results) == 1 and results[0]["payload"]["text"] == "selected"
