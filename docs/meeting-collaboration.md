# Sharing a meeting and asking questions

Open a meeting you own and select **Manage access**. Enter the exact email
address of an active Zabt account, select **Viewer** or **Editor**, and choose
**Add or update**. The meeting appears on the recipient's Home page with
**Shared with me**. This is not an email invitation, a copy, or group membership.

Viewers can consult the recording, transcript, summary and structured output
when available. Editors can also modify the summary. Direct access alone
does not let anyone manage members, move, reprocess or delete the meeting.
Change roles or select **Remove** in the same dialog. Independent group rights
continue to apply. Removing a grant does not delete the recipient's chats;
they cannot reopen them without meeting access.

## Private AI Chat

Select **AI Chat** inside the meeting, including one without a group. Ask a
question or reopen one of your own conversations. The retrieval scope is this
meeting, not the entire group. Indexing and an available chat provider are
required. Transcript sources link to the recording when a unique segment
can be matched; other sources do not receive estimated timestamps.

## API and rollout

- Owners: `GET` or `PUT /api/v1/meetings/{id}/members`. A PUT uses
  `{"email":"person@example.org","role":"viewer"}` or role `editor`.
  Revoke with `DELETE /api/v1/meetings/{id}/members/{user_id}`.
- Send `meeting_id` instead of `group_id` to `POST /api/v1/ai-chat/` and
  `GET /api/v1/ai-chat/conversations`. Exactly one scope is required.
  A conversation cannot be reused under another scope.
- Back up PostgreSQL and apply Alembic revision `v2w3x4y5z6a7` before serving
  the updated API. Existing group conversations keep their scope. The downgrade
  refuses to discard direct grants or meeting conversations. Plan an archive
  and a reviewed recovery procedure before rolling back a populated database.
