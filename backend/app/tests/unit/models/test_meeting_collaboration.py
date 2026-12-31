# SPDX-License-Identifier: AGPL-3.0-only
"""Storage invariants for direct access and private chats."""

import pytest
from sqlalchemy import create_engine, insert
from sqlalchemy.exc import IntegrityError

from app.models import MeetingMembership
from app.models.ai_chat import AIChatConversation


def test_grants_are_unique_and_reject_unknown_roles():
    table = MeetingMembership.__table__
    engine = create_engine("sqlite://")
    table.create(engine)
    with engine.begin() as conn:
        grant = insert(table).values(meeting_id=1, user_id=2, role="viewer")
        conn.execute(grant)
        with pytest.raises(IntegrityError):
            conn.execute(grant.values(role="editor"))
        with pytest.raises(IntegrityError):
            conn.execute(grant.values(user_id=3, role="owner"))
        conn.execute(grant.values(user_id=3, role="editor"))


def test_conversation_requires_exactly_one_scope():
    table = AIChatConversation.__table__
    engine = create_engine("sqlite://")
    table.create(engine)
    with engine.begin() as conn:
        chat = insert(table).values(owner_id=1, title="Question")
        conn.execute(chat.values(group_id=1))
        conn.execute(chat.values(meeting_id=1))
        with pytest.raises(IntegrityError):
            conn.execute(chat.values(group_id=1, meeting_id=1))
        with pytest.raises(IntegrityError):
            conn.execute(chat)
