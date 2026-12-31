# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2025-2026 Afeef Janjua
from collections.abc import Mapping
from datetime import datetime
from typing import Annotated, List, Any, Literal
from pydantic import BaseModel
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from sqlmodel import Session, select as sqlmodel_select
from sqlalchemy import func

from app.db.engine import engine

from app.api import deps
from app.models import (
    Meeting, MeetingCreate, MeetingRead, MeetingSummaryUpdate, User,
    TranscriptSegment, TranscriptSegmentRead, TranscriptWordRead, SpeakerBreakdown,
    VisualSegment, MeetingMembership, Group, GroupMembership, GroupMemberRole,
    TranscriptionType,
    EmailShareCreate, EmailShareRead, IntegrationProvider,
    MeetingProcessingAuditRead,
)
from app.services import analytics
from app.services.languages import catalog as lang_catalog
from app.services.languages import preferences as lang_prefs
from app.services.meeting import meeting_service
from app.services.meeting_intelligence import intelligence_service
from app.services.meeting_processing_audit import meeting_processing_audit
from app.services.notifications import notify
from app.services.pdf_export import pdf_export_service
from app.services.storage import (
    get_current_storage,
    get_current_storage_provider,
    get_storage_for_provider,
    storage_provider_from_object_key,
)
from app.services.email_share import email_share_service
from app.services.integration import integration_service
from app.services.group import group_service

router = APIRouter()


def _normalize_content_type(content_type: Any) -> str:
    """Return the stable MIME value stored for a meeting upload."""
    if not isinstance(content_type, str):
        return ""
    return content_type.split(";", 1)[0].strip().lower()


def _normalize_media_type(
    params: Mapping[str, Any] | None,
) -> Literal["audio", "video"] | None:
    """Map stored MIME metadata to the supported media presentation kind."""
    if not isinstance(params, Mapping):
        return None

    content_type = _normalize_content_type(params.get("content_type"))
    if content_type.startswith("audio/"):
        return "audio"
    if content_type.startswith("video/"):
        return "video"
    return None


def dispatch_transcription_job(meeting_id: int) -> None:
    """Kick off the full transcription pipeline for an existing meeting."""
    from app.worker import dispatch_pipeline
    dispatch_pipeline(meeting_id)


def _signed_download_url(
    object_key: str,
    *,
    storage_provider: str,
    public: bool = False,
    expiration: int | None = None,
) -> str:
    """Keep existing signed-URL behavior while tolerating provider method fallbacks."""
    provider_storage = get_storage_for_provider(storage_provider)
    methods = (
        ("get_public_presigned_download_url", "get_fresh_presigned_download_url", "get_presigned_download_url")
        if public
        else ("get_presigned_download_url", "get_fresh_presigned_download_url")
    )
    last_error: Exception | None = None
    for method_name in methods:
        method = getattr(provider_storage, method_name, None)
        if method is None:
            continue
        try:
            kwargs = {"expiration": expiration} if expiration is not None else {}
            return method(object_key, **kwargs)
        except Exception as error:
            last_error = error
    if last_error is not None:
        raise last_error
    raise RuntimeError("Storage provider cannot generate a signed URL")


def _capabilities(owner: bool, group_editor: bool, direct_role: str | None) -> dict[str, bool]:
    editor = owner or group_editor
    return {
        "can_edit": editor,
        "can_delete": owner,
        "can_share_email": owner,
        "can_retranscribe": editor,
        "can_reprocess": editor,
        "can_request_visual_breakdown": editor,
        "can_manage_access": owner,
        "shared_with_me": not owner and direct_role is not None,
        "can_edit_content": editor or direct_role == "editor",
    }


def _meeting_capabilities(meeting: Meeting, user_id: int | None) -> dict[str, bool]:
    if user_id is None:
        return _capabilities(False, False, None)
    with Session(engine) as session:
        direct = session.get(MeetingMembership, (meeting.id, user_id))
        group = session.get(Group, meeting.group_id) if meeting.group_id else None
        group_member = session.exec(
            sqlmodel_select(GroupMembership).where(
                GroupMembership.group_id == meeting.group_id,
                GroupMembership.user_id == user_id,
            )
        ).first() if group else None
        return _capabilities(
            meeting.owner_id == user_id,
            bool(group and (group.owner_id == user_id or (group_member and group_member.role == "editor"))),
            direct.role if direct else None,
        )


def _build_meeting_response(meeting: Meeting, user_id: int | None = None) -> MeetingRead:
    """Map Meeting + DB segments to MeetingRead with frontend-compatible field names."""
    segments = []
    speaker_durations: dict[str, float] = {}
    total_duration = 0.0

    for seg in meeting.segments:
        words = [
            TranscriptWordRead(
                word=w["word"],
                start=w["start"],
                end=w["end"],
                speaker=w.get("speaker") or w.get("speaker_label"),
            )
            for w in (seg.words or [])
        ]
        segments.append(TranscriptSegmentRead(
            start=seg.start_time,
            end=seg.end_time,
            text=seg.text,
            speaker=seg.speaker,
            words=words,
        ))
        dur = seg.end_time - seg.start_time
        speaker = seg.speaker or "SPEAKER_UNKNOWN"
        speaker_durations[speaker] = speaker_durations.get(speaker, 0.0) + dur
        total_duration += dur

    speakers = None
    if speaker_durations and total_duration > 0:
        speakers = {
            spk: SpeakerBreakdown(
                percentage=round((dur / total_duration) * 100, 1),
                name=spk,
            ).model_dump()
            for spk, dur in speaker_durations.items()
        }

    # Fetch highlights and layout hint for intelligence fields
    highlights_list = intelligence_service.get_highlights(meeting.id)
    meeting_type = meeting.meeting_type or "generic"
    layout_hint = intelligence_service.get_layout_hint(meeting_type)

    audio_url = None
    if meeting.file_path:
        try:
            audio_url = _signed_download_url(
                meeting.file_path,
                storage_provider=meeting.storage_provider,
                public=True,
            )
        except Exception:
            # Preserve the response contract even when the public endpoint is
            # unavailable; the internal signed URL remains usable by callers
            # that proxy media through the API.
            audio_url = None

    return MeetingRead(
        id=meeting.id,
        owner_id=meeting.owner_id,
        title=meeting.title,
        description=meeting.description,
        file_path=meeting.file_path,
        duration_seconds=meeting.duration_seconds,
        created_at=meeting.created_at,
        status=meeting.status,
        sub_status=meeting.sub_status,
        transcript_text=meeting.transcript_text,
        summary_text=meeting.summary_text,
        original_summary_text=meeting.original_summary_text,
        summary_edited=meeting.summary_edited,
        action_items_text=meeting.action_items_text,
        template_id=meeting.template_id,
        template_name=meeting.template_name,
        transcription_type=meeting.transcription_type,
        source_type=meeting.source_type,
        source_url=meeting.source_url,
        youtube_title=meeting.youtube_title,
        youtube_duration_seconds=meeting.youtube_duration_seconds,
        youtube_thumbnail_url=meeting.youtube_thumbnail_url,
        youtube_channel=meeting.youtube_channel,
        requested_language=meeting.requested_language,
        transliterated_text=meeting.transliterated_text,
        segments=segments,
        speakers=speakers,
        meeting_type=meeting_type,
        structured_output=meeting.structured_output,
        structured_output_status=meeting.structured_output_status,
        highlights=[h.model_dump() for h in highlights_list],
        layout_hint=layout_hint,
        group_id=meeting.group_id,
        audio_url=audio_url,
        media_type=_normalize_media_type(meeting.visual_breakdown_params),
        visual_breakdown_status=meeting.visual_breakdown_status,
        visual_breakdown_error=meeting.visual_breakdown_error,
        visual_breakdown_completed_at=meeting.visual_breakdown_completed_at,
        **_meeting_capabilities(meeting, user_id),
    )


def _get_meeting_for_access(meeting_id: int, user_id: int) -> Meeting:
    meeting = meeting_service.get_meeting_for_access(meeting_id, user_id)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return meeting

class MeetingCreateWithKey(MeetingCreate):
    file_key: str
    content_type: str | None = None
    transcription_type: TranscriptionType = TranscriptionType.GENERAL
    meeting_type: str = "generic"
    language: str | None = None

@router.post("/", response_model=MeetingRead)
def create_meeting(
    *,
    meeting_in: MeetingCreateWithKey,
    db: Session = Depends(deps.get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """
    Create new meeting record with status 'pending_upload'.
    Processing is triggered by the MinIO webhook when the file lands in the bucket.
    """
    # Resolve the requested language: validate explicit value or fall back to user's primary preference.
    requested_language: str | None = meeting_in.language
    if requested_language is not None:
        if not lang_catalog.code_exists(db, requested_language):
            raise HTTPException(
                status_code=400, detail=f"Unknown language: {requested_language}"
            )
    else:
        requested_language = lang_prefs.get_primary_code(db, current_user.id)

    meeting_data = MeetingCreate(
        title=meeting_in.title,
        description=meeting_in.description,
        file_path=meeting_in.file_key
    )
    try:
        storage_provider = storage_provider_from_object_key(meeting_in.file_key)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    meeting = meeting_service.create_meeting(
        meeting_data,
        owner_id=current_user.id,
        storage_provider=storage_provider.value,
    )
    if meeting_in.transcription_type != TranscriptionType.GENERAL:
        meeting_service.update_transcription_type(meeting.id, meeting_in.transcription_type)
    if meeting_in.meeting_type != "generic":
        meeting_service.update_meeting_type(meeting.id, meeting_in.meeting_type)
    if requested_language is not None:
        meeting_service.update_field(meeting.id, "requested_language", requested_language)
        meeting.requested_language = requested_language
    if meeting_in.content_type is not None:
        normalized_content_type = _normalize_content_type(meeting_in.content_type)
        meeting_service.update_field(
            meeting.id,
            "visual_breakdown_params",
            {"content_type": normalized_content_type},
        )
        meeting.visual_breakdown_params = {"content_type": normalized_content_type}
    # Build response directly — new meetings have no segments yet,
    # and the meeting object is detached from the session.
    return MeetingRead(
        id=meeting.id,
        owner_id=meeting.owner_id,
        title=meeting.title,
        description=meeting.description,
        file_path=meeting.file_path,
        duration_seconds=meeting.duration_seconds,
        created_at=meeting.created_at,
        status=meeting.status,
        sub_status=meeting.sub_status,
        transcript_text=meeting.transcript_text,
        summary_text=meeting.summary_text,
        action_items_text=meeting.action_items_text,
        transcription_type=meeting.transcription_type,
        source_type=meeting.source_type,
        source_url=meeting.source_url,
        youtube_title=meeting.youtube_title,
        youtube_duration_seconds=meeting.youtube_duration_seconds,
        youtube_thumbnail_url=meeting.youtube_thumbnail_url,
        youtube_channel=meeting.youtube_channel,
        requested_language=meeting.requested_language,
        group_id=meeting.group_id,
        media_type=_normalize_media_type(meeting.visual_breakdown_params),
        segments=[],
        speakers=None,
        **_capabilities(True, False, None),
    )

@router.get("/", response_model=List[MeetingRead])
def read_meetings(
    skip: int = 0,
    limit: int = 100,
    group_id: int | None = Query(default=None, ge=1),
    current_user: User = Depends(deps.get_current_active_user),
    q: Annotated[str | None, Query(max_length=120, description="Search titles, descriptions and summaries without AI")] = None,
) -> Any:
    """
    Retrieve meetings (without segments — use GET /{meeting_id} for full detail).
    """
    if group_id is not None:
        group_service.get_accessible(group_id, current_user.id)
    rows = meeting_service.get_meetings(
        owner_id=current_user.id,
        skip=skip,
        limit=limit,
        group_id=group_id,
        q=q,
    )
    meetings = []
    for row in rows:
        row_data = row._asdict()
        visual_breakdown_params = row_data.pop("visual_breakdown_params", None)
        row_data["media_type"] = _normalize_media_type(visual_breakdown_params)
        direct_role = row_data.pop("direct_role")
        group_owner = row_data.pop("group_owner_id")
        group_role = row_data.pop("group_role")
        row_data.update(_capabilities(
            row_data["owner_id"] == current_user.id,
            group_owner == current_user.id or group_role == "editor",
            direct_role,
        ))
        meetings.append(MeetingRead(**row_data))
    return meetings

class MeetingMemberUpsert(BaseModel):
    email: str
    role: GroupMemberRole


class MeetingMemberRead(BaseModel):
    user_id: int
    email: str
    role: GroupMemberRole


def _require_meeting_owner(session: Session, meeting_id: int, user_id: int) -> None:
    meeting = session.get(Meeting, meeting_id)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    if meeting.owner_id != user_id:
        raise HTTPException(status_code=403, detail="Only the meeting owner can manage access")


@router.get("/{meeting_id}/members", response_model=list[MeetingMemberRead])
def list_meeting_members(meeting_id: int, current_user: User = Depends(deps.get_current_active_user)):
    with Session(engine) as session:
        _require_meeting_owner(session, meeting_id, current_user.id)
        rows = session.exec(
            sqlmodel_select(User, MeetingMembership.role)
            .join(MeetingMembership, MeetingMembership.user_id == User.id)
            .where(MeetingMembership.meeting_id == meeting_id)
            .order_by(User.id)
        ).all()
        return [MeetingMemberRead(user_id=user.id, email=user.email, role=role) for user, role in rows]


@router.put("/{meeting_id}/members", response_model=MeetingMemberRead)
def upsert_meeting_member(meeting_id: int, payload: MeetingMemberUpsert, current_user: User = Depends(deps.get_current_active_user)):
    with Session(engine) as session:
        _require_meeting_owner(session, meeting_id, current_user.id)
        users = session.exec(sqlmodel_select(User).where(func.lower(User.email) == payload.email.strip().lower(), User.is_active.is_(True))).all()
        if len(users) != 1:
            raise HTTPException(status_code=404, detail="Active account not found")
        user = users[0]
        if user.id == current_user.id:
            raise HTTPException(status_code=400, detail="Owner already has access")
        grant = session.get(MeetingMembership, (meeting_id, user.id))
        if grant is None:
            grant = MeetingMembership(meeting_id=meeting_id, user_id=user.id, role=payload.role)
        else:
            grant.role = payload.role
        session.add(grant)
        session.commit()
        return MeetingMemberRead(user_id=user.id, email=user.email, role=payload.role)


@router.delete("/{meeting_id}/members/{user_id}", status_code=204)
def delete_meeting_member(meeting_id: int, user_id: int, current_user: User = Depends(deps.get_current_active_user)):
    with Session(engine) as session:
        _require_meeting_owner(session, meeting_id, current_user.id)
        grant = session.get(MeetingMembership, (meeting_id, user_id))
        if grant is None:
            raise HTTPException(status_code=404, detail="Member not found")
        session.delete(grant)
        session.commit()
    return Response(status_code=204)


@router.get("/{meeting_id}", response_model=MeetingRead)
def read_meeting(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """
    Get meeting by ID.
    """
    meeting = _get_meeting_for_access(meeting_id, current_user.id)
    return _build_meeting_response(meeting, current_user.id)


@router.get("/{meeting_id}/processing-audit", response_model=MeetingProcessingAuditRead)
def read_meeting_processing_audit(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Return the durable processing audit for an accessible meeting."""
    meeting = _get_meeting_for_access(meeting_id, current_user.id)
    return meeting_processing_audit.list_for_meeting(
        meeting_id=meeting_id,
        owner_id=meeting.owner_id,
    )


@router.get("/{meeting_id}/export/pdf")
def export_meeting_pdf(
    meeting_id: int,
    type: Literal["summary", "transcript"] = Query(..., description="Export type"),
    current_user: User = Depends(deps.get_current_active_user),
) -> Response:
    """Generate and download a PDF of the meeting summary or transcript."""
    meeting = _get_meeting_for_access(meeting_id, current_user.id)
    if meeting.status != "completed":
        raise HTTPException(
            status_code=400,
            detail="PDF export is only available for completed meetings.",
        )

    safe_title = pdf_export_service._sanitize_filename(meeting.title)

    try:
        if type == "summary":
            pdf_bytes = pdf_export_service.generate_summary_pdf(meeting)
            filename = f"{safe_title}-summary.pdf"
        else:
            if not meeting.segments:
                raise HTTPException(
                    status_code=400, detail="Meeting has no transcript segments."
                )
            # Build speakers dict from segments (same logic as _build_meeting_response)
            speaker_durations: dict[str, float] = {}
            total_duration = 0.0
            for seg in meeting.segments:
                dur = seg.end_time - seg.start_time
                speaker = seg.speaker or "SPEAKER_UNKNOWN"
                speaker_durations[speaker] = speaker_durations.get(speaker, 0.0) + dur
                total_duration += dur

            speakers: dict[str, dict] = {}
            if speaker_durations and total_duration > 0:
                speakers = {
                    spk: {"name": spk, "percentage": round((dur / total_duration) * 100, 1)}
                    for spk, dur in speaker_durations.items()
                }

            pdf_bytes = pdf_export_service.generate_transcript_pdf(
                meeting, meeting.segments, speakers
            )
            filename = f"{safe_title}-transcript.pdf"
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail="Failed to generate PDF. Please try again.",
        ) from e

    notify(
        "pdf_exported",
        current_user.email or str(current_user.id),
        meeting.title,
        meeting_id=meeting.id,
        extra={"Type": type},
    )
    analytics.capture(
        current_user.id,
        "pdf_exported",
        {
            "meeting_id": meeting_id,
            "export_type": type,
            "source_type": meeting.source_type,
        },
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.delete("/{meeting_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_meeting(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> None:
    """
    Permanently delete a meeting and its associated file.
    """
    meeting = meeting_service.get_meeting_for_owner(meeting_id, current_user.id)
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    if meeting.status in ["processing", "queued"]:
        raise HTTPException(
            status_code=400,
            detail="Cannot delete a meeting while it is processing."
        )

    # Resolve once so audio and derived visual artifacts use the meeting's provider.
    try:
        meeting_storage = get_storage_for_provider(meeting.storage_provider)
    except Exception as e:
        meeting_storage = None
        print(
            f"Warning: Failed to resolve storage provider {meeting.storage_provider}. "
            f"Error: {e}"
        )

    # Attempt to delete the physical file first. Preserve the existing behavior of
    # deleting the DB record even when the object store is unavailable.
    if meeting_storage is not None and meeting.file_path:
        try:
            meeting_storage.delete_file(meeting.file_path)
        except Exception as e:
            print(f"Warning: Failed to delete file at {meeting.file_path}. Error: {e}")

    # Visual breakdown artifacts (keyframes + raw_output.json) live under a per-meeting
    # prefix. Wipe the prefix in that same provider to avoid orphaned screenshots.
    if meeting_storage is not None and meeting.owner_id is not None:
        visual_prefix = f"users/{meeting.owner_id}/meetings/{meeting_id}/visual/"
        try:
            meeting_storage.delete_prefix(visual_prefix)
        except Exception as e:
            print(f"Warning: Failed to delete visual prefix {visual_prefix}. Error: {e}")

    # Then delete the database record
    success = meeting_service.delete_meeting(meeting_id)
    if not success:
        raise HTTPException(status_code=500, detail="Failed to delete meeting record.")

@router.patch("/{meeting_id}/summary")
def update_meeting_summary(
    meeting_id: int,
    body: MeetingSummaryUpdate,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Update the summary text of a completed meeting."""
    meeting = _get_meeting_for_access(meeting_id, current_user.id)
    if meeting.status in ("processing", "queued"):
        raise HTTPException(
            status_code=400,
            detail="Cannot edit summary while meeting is processing.",
        )
    if not body.summary_text.strip():
        raise HTTPException(status_code=400, detail="Summary text cannot be empty.")

    updated = meeting_service.update_summary_for_user(
        meeting_id, current_user.id, body.summary_text
    )
    return {
        "id": updated.id,
        "summary_text": updated.summary_text,
        "original_summary_text": updated.original_summary_text,
        "summary_edited": updated.summary_edited,
    }


@router.post("/{meeting_id}/summary/restore")
def restore_meeting_summary(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Restore the original AI-generated summary."""
    meeting = _get_meeting_for_access(meeting_id, current_user.id)
    if meeting.original_summary_text is None:
        raise HTTPException(
            status_code=400,
            detail="No original summary available to restore.",
        )

    restored = meeting_service.restore_summary_for_user(meeting_id, current_user.id)
    return {
        "id": restored.id,
        "summary_text": restored.summary_text,
        "original_summary_text": restored.original_summary_text,
        "summary_edited": restored.summary_edited,
    }


from typing import Optional as Opt


class YouTubeIngestRequest(BaseModel):
    url: str
    transcription_type: TranscriptionType = TranscriptionType.GENERAL


@router.post("/youtube", response_model=MeetingRead, status_code=201)
def ingest_youtube_url(
    body: YouTubeIngestRequest,
    current_user: User = Depends(deps.get_current_active_user),
    db: Session = Depends(deps.get_db),
) -> Any:
    """Submit a YouTube URL to create a meeting and dispatch background processing."""
    from app.services.youtube import validate_youtube_url, is_playlist_url
    from app.worker import dispatch_youtube_pipeline

    url = body.url.strip()

    if is_playlist_url(url):
        raise HTTPException(
            status_code=400,
            detail="Playlist URLs are not supported. Please paste a single video URL.",
        )

    if not validate_youtube_url(url):
        raise HTTPException(
            status_code=400,
            detail="Please enter a valid YouTube video URL",
        )

    active_count = meeting_service.count_active_youtube(current_user.id)
    if active_count >= 3:
        raise HTTPException(
            status_code=429,
            detail="You have reached the maximum of 3 concurrent YouTube ingestions. Please wait for an existing one to complete.",
        )

    storage_provider = get_current_storage_provider(db)
    meeting = meeting_service.create_from_youtube(
        url,
        owner_id=current_user.id,
        storage_provider=storage_provider,
    )
    if body.transcription_type != TranscriptionType.GENERAL:
        meeting_service.update_transcription_type(meeting.id, body.transcription_type)
    dispatch_youtube_pipeline(meeting.id)

    return MeetingRead(
        id=meeting.id,
        owner_id=meeting.owner_id,
        title=meeting.title,
        description=meeting.description,
        file_path=meeting.file_path,
        duration_seconds=meeting.duration_seconds,
        created_at=meeting.created_at,
        status=meeting.status,
        sub_status=meeting.sub_status,
        transcript_text=meeting.transcript_text,
        summary_text=meeting.summary_text,
        action_items_text=meeting.action_items_text,
        transcription_type=body.transcription_type,
        source_type=meeting.source_type,
        source_url=meeting.source_url,
        youtube_title=meeting.youtube_title,
        youtube_duration_seconds=meeting.youtube_duration_seconds,
        youtube_thumbnail_url=meeting.youtube_thumbnail_url,
        youtube_channel=meeting.youtube_channel,
        group_id=meeting.group_id,
        segments=[],
        speakers=None,
        **_capabilities(True, False, None),
    )


class ResummarizeRequest(BaseModel):
    template_id: Opt[int] = None


@router.post("/{meeting_id}/summarize", status_code=202)
def resummarize_meeting(
    meeting_id: int,
    body: ResummarizeRequest = ResummarizeRequest(),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Trigger re-summarization of a meeting using a specified (or default) template."""
    meeting = meeting_service.require_editor_for_user(meeting_id, current_user.id)
    from celery import chain
    from app.worker import (
        _audit_headers,
        on_stage_failure,
        stage_embedding,
        stage_extract_highlights,
        stage_extract_structured_output,
        stage_infer_title,
        stage_summarize,
    )

    admission = meeting_processing_audit.create_resummarize_run(meeting_id)
    if admission is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Meeting already has active processing or could not admit re-summarization.",
        )
    run, prior_state = admission
    attempt_id = getattr(run, "dispatch_attempt_id", None)
    if (
        run is None
        or run.id is None
        or not attempt_id
        or run.trigger != "resummarize"
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Could not create a current processing run for re-summarization.",
        )

    summary_signature = stage_summarize.s(template_id=body.template_id).set(
        headers=_audit_headers(run.id, meeting_id, "stage_summarize", attempt_id),
        link_error=[on_stage_failure.s()],
    )
    title_signature = stage_infer_title.s().set(
        headers=_audit_headers(run.id, meeting_id, "stage_infer_title", attempt_id),
        link_error=[on_stage_failure.s()],
    )
    highlights_signature = stage_extract_highlights.s().set(
        headers=_audit_headers(
            run.id, meeting_id, "stage_extract_highlights", attempt_id
        ),
        link_error=[on_stage_failure.s()],
    )
    structured_signature = stage_extract_structured_output.s().set(
        headers=_audit_headers(
            run.id, meeting_id, "stage_extract_structured_output", attempt_id
        ),
        link_error=[on_stage_failure.s()],
    )
    embedding_signature = stage_embedding.s().set(
        headers=_audit_headers(run.id, meeting_id, "stage_embedding", attempt_id),
        link_error=[on_stage_failure.s()],
    )
    try:
        result = chain(
            summary_signature,
            title_signature,
            highlights_signature,
            structured_signature,
            embedding_signature,
        ).apply_async(
            args=[meeting_id]
        )
    except Exception as exc:
        try:
            restored = meeting_processing_audit.update_meeting_state_for_attempt(
                meeting_id=meeting_id,
                run_id=run.id,
                attempt_id=attempt_id,
                status=prior_state[0],
                sub_status=prior_state[1],
                heartbeat_at=prior_state[2],
            )
        except Exception:
            restored = False
        try:
            failure_recorded = meeting_processing_audit.run_failed(
                run.id,
                attempt_id=attempt_id,
                error="Could not enqueue standalone re-summarization",
            )
        except Exception:
            failure_recorded = False
        if not failure_recorded:
            detail = (
                "Queueing failed; failure of the exact processing run could not be "
                "confirmed in the audit."
            )
        elif not restored:
            detail = (
                "Queueing failed and the run was marked failed, but meeting-state "
                "restoration could not be confirmed."
            )
        else:
            detail = "Could not queue re-summarization; the run was marked failed."
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=detail,
        ) from exc

    root_task_id = getattr(result, "id", None)
    root_task_recorded = meeting_processing_audit.set_root_task(
        run.id, root_task_id, attempt_id=attempt_id
    )
    response = {
        "meeting_id": meeting_id,
        "status": "processing",
        "sub_status": "summarizing",
        "template_id": body.template_id,
        "run_id": run.id,
        "root_task_id": root_task_id,
        "root_task_recorded": root_task_recorded,
    }
    if not root_task_recorded:
        response["warning"] = (
            "The task was queued, but its root task ID was not recorded; processing may continue."
        )
    return response


@router.post("/{meeting_id}/processing-runs/{run_id}/cancel")
def cancel_meeting_processing_run(
    meeting_id: int,
    run_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Cancel the exact current run owned by the authenticated meeting owner."""
    meeting = meeting_service.get(Meeting, meeting_id)
    if meeting is None or meeting.owner_id != current_user.id:
        raise HTTPException(status_code=404, detail="Meeting not found")
    if not meeting_processing_audit.cancel_run(
        meeting_id=meeting_id,
        run_id=run_id,
        owner_id=current_user.id,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="The processing run is not current or is no longer active.",
        )
    return {
        "meeting_id": meeting_id,
        "run_id": run_id,
        "status": "cancelled",
        "message": (
            "Cancellation is recorded. Committed work may remain, and an in-flight "
            "provider call may finish; later writes from this run are rejected."
        ),
    }


class ReTranscribeRequest(BaseModel):
    language: str


@router.post("/{meeting_id}/re-transcribe", response_model=MeetingRead)
def re_transcribe_meeting(
    meeting_id: int,
    payload: ReTranscribeRequest,
    db: Session = Depends(deps.get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Update the requested language and re-dispatch the transcription pipeline."""
    meeting = meeting_service.require_editor_in_session(
        db, meeting_id, current_user.id
    )

    if not lang_catalog.code_exists(db, payload.language):
        raise HTTPException(
            status_code=400, detail=f"Unknown language: {payload.language}"
        )

    old_language = meeting.requested_language
    meeting.requested_language = payload.language
    meeting.status = "queued"
    meeting.sub_status = None
    meeting.processing_heartbeat_at = datetime.utcnow()
    meeting.transliterated_text = None

    # Delete old segments so the UI doesn't show stale transcript
    from sqlmodel import select as sqlmodel_select
    from app.models.base import TranscriptSegment
    old_segments = db.exec(
        sqlmodel_select(TranscriptSegment).where(TranscriptSegment.meeting_id == meeting_id)
    ).all()
    for seg in old_segments:
        db.delete(seg)

    db.add(meeting)
    db.commit()
    db.refresh(meeting)

    try:
        analytics.capture(
            current_user.id,
            "meeting_re_transcribed",
            {
                "meeting_id": meeting_id,
                "old_language": old_language,
                "new_language": payload.language,
            },
        )
    except Exception:
        import logging
        logging.getLogger(__name__).warning(
            "Failed to capture meeting_re_transcribed", exc_info=True
        )

    dispatch_transcription_job(meeting.id)
    return _build_meeting_response(meeting, current_user.id)


class ReprocessRequest(BaseModel):
    # "resume" continues from the last durable stage; "restart" rebuilds everything.
    mode: Literal["resume", "restart"] = "resume"


@router.post("/{meeting_id}/reprocess", response_model=MeetingRead)
def reprocess_failed_meeting(
    meeting_id: int,
    body: ReprocessRequest | None = None,
    db: Session = Depends(deps.get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Resume a failed meeting from durable outputs, or rebuild it on request."""
    from app.worker import dispatch_reprocess_resume

    meeting = meeting_service.require_editor_in_session(
        db, meeting_id, current_user.id
    )

    if meeting.status != "failed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only failed meetings can be reprocessed.",
        )
    if not meeting.file_path or not meeting.file_path.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Meeting has no stored media file to reprocess.",
        )

    mode = body.mode if body is not None else "resume"
    if mode == "resume":
        # Keep every durable output (audio, transcript, transliteration, visual
        # segments) and let the resume plan dispatch only what is still missing.
        if meeting.visual_breakdown_status == "processing":
            meeting.visual_breakdown_status = None
            meeting.visual_breakdown_error = None
        meeting.status = "queued"
        meeting.sub_status = None
        meeting.processing_heartbeat_at = datetime.utcnow()
        db.add(meeting)
        db.commit()
        db.refresh(meeting)

        meeting_processing_audit.create_run(meeting.id, trigger="reprocess")
        dispatch_reprocess_resume(meeting.id)
        return _build_meeting_response(meeting, current_user.id)

    meeting.status = "queued"
    meeting.sub_status = None
    meeting.processing_heartbeat_at = datetime.utcnow()
    meeting.transcript_text = None
    meeting.summary_text = None
    meeting.original_summary_text = None
    meeting.summary_edited = False
    meeting.action_items_text = None
    meeting.structured_output = None
    meeting.structured_output_status = "pending"
    meeting.transliterated_text = None
    meeting.visual_breakdown_status = None
    meeting.visual_breakdown_error = None
    meeting.visual_breakdown_completed_at = None
    meeting.visual_raw_output_s3_key = None
    meeting.visual_breakdown_model = None
    # The upload's media type is source metadata, not run-scoped visual state.
    # Keep it so a failed-video retry remains a video in API responses and playback.
    source_content_type = _normalize_content_type(
        (meeting.visual_breakdown_params or {}).get("content_type")
    )
    meeting.visual_breakdown_params = (
        {"content_type": source_content_type} if source_content_type else None
    )

    for segment in db.exec(
        sqlmodel_select(TranscriptSegment).where(TranscriptSegment.meeting_id == meeting_id)
    ).all():
        db.delete(segment)
    for visual_segment in db.exec(
        sqlmodel_select(VisualSegment).where(VisualSegment.meeting_id == meeting_id)
    ).all():
        db.delete(visual_segment)

    db.add(meeting)
    db.commit()
    db.refresh(meeting)

    meeting_processing_audit.create_run(meeting.id, trigger="reprocess")
    dispatch_transcription_job(meeting.id)
    return _build_meeting_response(meeting, current_user.id)


class PresignedUploadRequest(BaseModel):
    filename: str
    content_type: str

class PresignedUploadResponse(BaseModel):
    upload_url: str
    file_key: str
    storage_provider: str

@router.post("/presigned-upload", response_model=PresignedUploadResponse)
def request_presigned_upload_url(
    req: PresignedUploadRequest,
    current_user: User = Depends(deps.get_current_active_user),
    db: Session = Depends(deps.get_db),
) -> Any:
    """
    Request a Presigned S3/MinIO URL for direct media upload.
    Returns the storage_provider so the frontend knows whether to call confirm-upload.
    """
    current_storage = get_current_storage(db)
    upload_url, file_key = current_storage.generate_presigned_upload_url(
        user_id=current_user.id,
        filename=req.filename,
        content_type=req.content_type
    )

    return PresignedUploadResponse(
        upload_url=upload_url,
        file_key=file_key,
        storage_provider=current_storage.provider_name,
    )


@router.post("/{meeting_id}/confirm-upload")
def confirm_upload(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """
    Confirm that a file upload to S3/R2 is complete and trigger the transcription pipeline.
    Used when STORAGE_PROVIDER=s3 (MinIO uses webhooks instead).
    """
    meeting = meeting_service.get_meeting_for_owner(meeting_id, current_user.id)
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")
    if meeting.status != "pending_upload":
        raise HTTPException(status_code=400, detail="Meeting is not awaiting upload")

    result = meeting_service.initiate_processing(meeting.file_path)
    if result:
        notify("upload_started", current_user.email or str(current_user.id), meeting.title, meeting_id=meeting.id)
        return {"status": "ok", "meeting_id": meeting.id, "message": "Processing triggered"}

    return {"status": "skipped", "meeting_id": meeting.id, "message": "Could not initiate processing"}


# ── Email share endpoints ──────────────────────────────────────────────────


@router.post("/{meeting_id}/share-email", response_model=EmailShareRead, status_code=202)
def share_meeting_via_email(
    meeting_id: int,
    payload: EmailShareCreate,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Send meeting summary to selected recipients via email (async)."""
    from app.worker import send_meeting_summary_emails

    # Ownership check
    meeting = meeting_service.get_meeting_for_owner(meeting_id, current_user.id)
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")
    if meeting.status != "completed":
        raise HTTPException(
            status_code=400,
            detail="Email sharing is only available for completed meetings.",
        )

    # Validate recipient count
    if len(payload.recipient_emails) > 50:
        raise HTTPException(
            status_code=400,
            detail="Maximum 50 recipients per share action.",
        )
    if not payload.recipient_emails:
        raise HTTPException(status_code=400, detail="At least one recipient is required.")

    # Validate Microsoft integration exists
    integration = integration_service.get_by_provider(
        current_user.id, IntegrationProvider.MICROSOFT
    )
    if not integration:
        raise HTTPException(
            status_code=400,
            detail="Microsoft integration not connected. Connect your account first.",
        )

    # Dispatch async Celery task
    send_meeting_summary_emails.delay(
        meeting_id, current_user.id, payload.recipient_emails
    )

    # Return immediate pending response
    return EmailShareRead(
        id=0,  # Will be assigned by the Celery task
        meeting_id=meeting_id,
        recipients=[
            {"email": e, "name": "", "status": "pending"}
            for e in payload.recipient_emails
        ],
        status="pending",
        sent_at=None,
        created_at=meeting.created_at,
    )


@router.get("/{meeting_id}/shares", response_model=List[EmailShareRead])
def list_meeting_shares(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """List past email shares for a meeting."""
    meeting = meeting_service.get_meeting_for_owner(meeting_id, current_user.id)
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    return email_share_service.get_shares_for_meeting(meeting_id, current_user.id)


@router.post("/{meeting_id}/visual-breakdown", status_code=202)
def request_visual_breakdown(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> dict:
    """Queue visual analysis without reopening a completed meeting."""
    from app.worker import on_stage_failure, stage_visual_breakdown

    meeting = meeting_service.require_editor_for_user(meeting_id, current_user.id)
    if not meeting.file_path:
        raise HTTPException(status_code=400, detail="Meeting has no video file")

    admission = meeting_processing_audit.create_visual_breakdown_run(meeting_id)
    if admission is None:
        raise HTTPException(
            status_code=409,
            detail="Visual analysis requires a completed meeting with no active processing run",
        )

    run, _run_epoch = admission
    attempt_id = run.dispatch_attempt_id
    if run.id is None or not attempt_id:
        raise HTTPException(status_code=409, detail="Visual analysis could not be admitted")
    headers = {
        "meeting_id": str(meeting_id),
        "stage": "stage_visual_breakdown",
        "meeting_processing_run_id": str(run.id),
        "dispatch_attempt_id": attempt_id,
        "meeting_processing_terminal_success": "true",
    }
    try:
        result = stage_visual_breakdown.apply_async(
            args=[meeting_id],
            headers=headers,
            link_error=[on_stage_failure.s()],
        )
    except Exception as error:
        failed_meeting = meeting_service.mark_failed(
            meeting_id,
            "Visual analysis could not be queued",
            processing_run_id=run.id,
            dispatch_attempt_id=attempt_id,
        )
        if failed_meeting is not None:
            meeting_processing_audit.run_failed(
                run.id, attempt_id=attempt_id, error=error
            )
        raise HTTPException(
            status_code=503,
            detail="Visual analysis could not be queued",
        ) from error

    response = {
        "meeting_id": meeting_id,
        "run_id": run.id,
        "visual_breakdown_status": "queued",
    }
    try:
        root_task_saved = meeting_processing_audit.set_root_task(
            run.id, getattr(result, "id", None), attempt_id=attempt_id
        )
    except Exception:
        root_task_saved = False
    if not root_task_saved:
        response["warning"] = (
            "Visual analysis was queued, but its root task ID could not be saved."
        )
    return response


from datetime import datetime as _datetime  # noqa: E402


class _TranscriptLineOut(BaseModel):
    speaker: str | None
    text: str
    start: float
    end: float


class _VisualSegmentOut(BaseModel):
    id: int
    sequence: int
    start_time: float
    end_time: float
    screenshot_url: str
    caption: str
    confidence: float
    transcript_lines: list[_TranscriptLineOut]


class VisualBreakdownResponse(BaseModel):
    meeting_id: int
    visual_breakdown_status: str | None
    visual_breakdown_completed_at: _datetime | None
    visual_segments: list[_VisualSegmentOut]


@router.get("/{meeting_id}/visual-segments", response_model=VisualBreakdownResponse)
def get_visual_segments(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> VisualBreakdownResponse:
    """Return visual segments for a meeting with transcript lines aligned by timestamp.
    Returns empty `visual_segments` and null status when no breakdown has been run."""
    from app.services.visual_segments import VisualSegmentService

    meeting = _get_meeting_for_access(meeting_id, current_user.id)

    aligned = VisualSegmentService().get_with_transcript_alignment(meeting_id)
    return VisualBreakdownResponse(
        meeting_id=meeting_id,
        visual_breakdown_status=meeting.visual_breakdown_status,
        visual_breakdown_completed_at=meeting.visual_breakdown_completed_at,
        visual_segments=[
            _VisualSegmentOut(
                id=seg.id,
                sequence=seg.sequence,
                start_time=seg.start_time,
                end_time=seg.end_time,
                screenshot_url=_signed_download_url(
                    seg.screenshot_s3_key,
                    storage_provider=meeting.storage_provider,
                    expiration=3600,
                ),
                caption=seg.caption,
                confidence=seg.confidence,
                transcript_lines=[
                    _TranscriptLineOut(
                        speaker=tl.speaker, text=tl.text, start=tl.start, end=tl.end,
                    )
                    for tl in seg.transcript_lines
                ],
            )
            for seg in aligned
        ],
    )


# ── Group assignment endpoint ─────────────────────────────────────────────


class AssignGroupPayload(BaseModel):
    """Payload for assigning a group to a meeting."""
    group_id: int | None


class MeetingReindexResponse(BaseModel):
    status: Literal["accepted"]
    task_id: str


def _enqueue_meeting_reindex(meeting_id: int):
    from app.worker import reindex_meeting

    return reindex_meeting.delay(meeting_id)


def _enqueue_group_assignment_indexing(
    meeting_id: int,
    old_group_id: int | None,
    new_group_id: int | None,
) -> None:
    """Dispatch cleanup and indexing after every durable assignment request."""
    _enqueue_meeting_reindex(meeting_id)


@router.patch("/{meeting_id}/assign-group", response_model=MeetingRead)
def assign_group_to_meeting(
    meeting_id: int,
    payload: AssignGroupPayload,
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Assign or unassign a group to a meeting."""
    group_id = payload.group_id

    with Session(engine) as session:
        meeting_for_update = session.exec(
            sqlmodel_select(Meeting)
            .where(Meeting.id == meeting_id)
            .with_for_update()
        ).first()
        if meeting_for_update is None:
            raise HTTPException(status_code=404, detail="Meeting not found")
        old_group_id = meeting_for_update.group_id
        meeting_service.require_editor_in_session(session, meeting_id, current_user.id)
        if group_id is not None:
            meeting_service.require_group_editor_in_session(
                session, group_id, current_user.id
            )
        meeting_for_update.group_id = group_id
        session.add(meeting_for_update)
        session.commit()
        session.refresh(meeting_for_update)

        try:
            _enqueue_group_assignment_indexing(meeting_id, old_group_id, group_id)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail={
                    "code": "meeting_reindex_pending",
                    "meeting_id": meeting_id,
                    "group_id": group_id,
                    "message": (
                        "The meeting assignment was saved, but its AI index is pending. "
                        "Retry the meeting index operation."
                    ),
                },
            ) from exc
        return _build_meeting_response(meeting_for_update, current_user.id)


@router.post(
    "/{meeting_id}/reindex",
    response_model=MeetingReindexResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
def reindex_meeting_endpoint(
    meeting_id: int,
    current_user: User = Depends(deps.get_current_active_user),
) -> MeetingReindexResponse:
    """Queue a retryable meeting index refresh for an authorized editor."""
    with Session(engine) as session:
        meeting_service.require_editor_in_session(session, meeting_id, current_user.id)
    try:
        async_result = _enqueue_meeting_reindex(meeting_id)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "meeting_reindex_pending",
                "meeting_id": meeting_id,
                "message": "The meeting index could not be queued. Please retry.",
            },
        ) from exc
    return MeetingReindexResponse(status="accepted", task_id=str(async_result.id))
