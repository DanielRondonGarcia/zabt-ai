# SPDX-License-Identifier: AGPL-3.0-only
"""Direct meeting grants and single-meeting conversation scope."""

import sqlalchemy as sa
from alembic import op

revision = "v2w3x4y5z6a7"
down_revision = "u1v2w3x4y5z6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "meetingmembership",
        sa.Column("meeting_id", sa.Integer(), sa.ForeignKey("meeting.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("user.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("role", sa.String(16), nullable=False),
        sa.CheckConstraint("role IN ('viewer', 'editor')", name="ck_meetingmembership_role"),
    )
    op.create_index("ix_meetingmembership_user_meeting", "meetingmembership", ["user_id", "meeting_id"])
    op.add_column("aichatconversation", sa.Column("meeting_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_aichatconversation_meeting", "aichatconversation", "meeting",
        ["meeting_id"], ["id"], ondelete="CASCADE",
    )
    op.alter_column("aichatconversation", "group_id", existing_type=sa.Integer(), nullable=True)
    op.create_check_constraint(
        "ck_aichatconversation_one_scope", "aichatconversation",
        "(group_id IS NULL) <> (meeting_id IS NULL)",
    )
    op.create_index("ix_aichatconversation_meeting_id", "aichatconversation", ["meeting_id"])
    op.create_index(
        "ix_aichatconversation_owner_meeting_updated", "aichatconversation",
        ["owner_id", "meeting_id", "updated_at"],
    )


def downgrade() -> None:
    # Never silently discard access grants or private conversations.
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM meetingmembership)
               OR EXISTS (SELECT 1 FROM aichatconversation WHERE meeting_id IS NOT NULL)
            THEN RAISE EXCEPTION 'Archive and remove direct grants and meeting chats before downgrade';
            END IF;
        END $$;
    """)
    op.alter_column("aichatconversation", "group_id", existing_type=sa.Integer(), nullable=False)
    op.drop_constraint("ck_aichatconversation_one_scope", "aichatconversation", type_="check")
    op.drop_index("ix_aichatconversation_owner_meeting_updated", table_name="aichatconversation")
    op.drop_index("ix_aichatconversation_meeting_id", table_name="aichatconversation")
    op.drop_constraint("fk_aichatconversation_meeting", "aichatconversation", type_="foreignkey")
    op.drop_column("aichatconversation", "meeting_id")
    op.drop_table("meetingmembership")
