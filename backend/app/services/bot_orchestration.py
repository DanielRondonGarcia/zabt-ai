# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2025-2026 Afeef Janjua
"""Bot orchestration — dispatch bots to join meetings, handle callbacks."""

from datetime import datetime
from typing import Optional
from uuid import UUID, uuid4

import httpx
from sqlalchemy import update
from sqlmodel import Session, select

from app.core.config import settings
from app.core.logging import get_logger
from app.db.engine import engine
from app.models.bot_job import BotJob, BotJobStatus
from app.models.calendar_event import BotStatus, CalendarEvent

logger = get_logger(__name__)


class BotOrchestrationService:
    def __init__(self):
        self.bot_worker_url = settings.BOT_WORKER_URL

    async def dispatch_bot(self, calendar_event: CalendarEvent) -> BotJob:
        """Claim an idle event atomically before contacting the worker."""
        if not calendar_event.join_url:
            raise ValueError(f"CalendarEvent {calendar_event.id} has no join_url")

        with Session(engine) as session:
            claimed = session.exec(
                update(CalendarEvent)
                .where(
                    CalendarEvent.id == calendar_event.id,
                    CalendarEvent.bot_status == BotStatus.IDLE,
                )
                .values(bot_status=BotStatus.SCHEDULED, updated_at=datetime.utcnow())
            )
            if not claimed.rowcount:
                job = session.exec(
                    select(BotJob)
                    .where(BotJob.calendar_event_id == calendar_event.id)
                    .order_by(BotJob.id.desc())
                ).first()
                if job is None:
                    raise RuntimeError("Event already claimed without a bot job")
                return job
            # Persist the worker's opaque lookup key before the POST. If its
            # response is lost we can use the existing status endpoint.
            dispatch_id = str(uuid4())
            job = BotJob(
                calendar_event_id=calendar_event.id,
                join_url=calendar_event.join_url,
                status=BotJobStatus.QUEUED,
                worker_instance_id=dispatch_id,
                error_message="Dispatch pending; awaiting worker confirmation",
            )
            session.add(job)
            session.commit()
            session.refresh(job)
            job_id = job.id

        payload = {
            "join_url": calendar_event.join_url,
            "event_id": calendar_event.id,
            "bot_job_id": job_id,
            "dispatch_id": dispatch_id,
            "callback_url": "http://api:8000/api/v1/integrations/bot-callback",
        }
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                response = await client.post(f"{self.bot_worker_url}/jobs", json=payload)
                response.raise_for_status()
                data = response.json()
                if not isinstance(data.get("id") or data.get("worker_instance_id"), str):
                    raise ValueError("Worker response did not include a job identifier")
        except Exception as exc:
            # Connection establishment failures and validation rejection are definite;
            # everything else may have reached the worker and must never be retried blindly.
            definite = isinstance(exc, httpx.ConnectError) or (
                isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in (400, 422)
            )
            with Session(engine) as session:
                changed = session.exec(
                    update(BotJob)
                    .where(BotJob.id == job_id, BotJob.status == BotJobStatus.QUEUED)
                    .values(
                        status=BotJobStatus.FAILED if definite else BotJobStatus.QUEUED,
                        error_message=(
                            "Failed to dispatch to bot worker"
                            if definite
                            else "Delivery uncertain; awaiting worker reconciliation"
                        ),
                        updated_at=datetime.utcnow(),
                    )
                )
                if definite and changed.rowcount:
                    session.exec(
                        update(CalendarEvent)
                        .where(
                            CalendarEvent.id == calendar_event.id,
                            CalendarEvent.bot_status == BotStatus.SCHEDULED,
                        )
                        .values(bot_status=BotStatus.IDLE, updated_at=datetime.utcnow())
                    )
                session.commit()
            raise

        with Session(engine) as session:
            # Conditional status update cannot roll back an early callback.
            session.exec(
                update(BotJob)
                .where(BotJob.id == job_id)
                .values(
                    worker_instance_id=data.get("id") or data.get("worker_instance_id"),
                    updated_at=datetime.utcnow(),
                )
            )
            session.exec(
                update(BotJob)
                .where(
                    BotJob.id == job_id,
                    BotJob.status == BotJobStatus.QUEUED,
                )
                .values(status=BotJobStatus.JOINING, error_message=None)
            )
            session.commit()
            return session.get(BotJob, job_id)

    async def reconcile_dispatch(self, job_id: int) -> None:
        """Read worker state without resubmitting an uncertain delivery."""
        with Session(engine) as session:
            job = session.get(BotJob, job_id)
            if not job or job.status != BotJobStatus.QUEUED or not job.worker_instance_id:
                return
            event_id = job.calendar_event_id
            try:
                dispatch_id = str(UUID(job.worker_instance_id))
            except ValueError:
                logger.warning("Bot job %s has no valid worker lookup ID", job_id)
                return
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{self.bot_worker_url}/jobs/{dispatch_id}")
            response.raise_for_status()
            data = response.json()
        if data.get("status") == "not_found":
            logger.warning("Bot job %s remains uncertain: worker has no matching job", job_id)
            return
        if data.get("id") != dispatch_id:
            logger.warning("Rejected mismatched worker response for bot job %s", job_id)
            return
        if data.get("result"):
            result = data["result"]
            if (
                not isinstance(result, dict)
                or result.get("bot_job_id") != job_id
                or result.get("event_id") != event_id
                or result.get("status") not in ("completed", "failed")
            ):
                logger.warning("Rejected mismatched worker result for bot job %s", job_id)
                return
            self.handle_callback(result)
            return
        if data.get("status") not in (
            "queued",
            "joining",
            "waiting_lobby",
            "recording",
            "uploading",
        ):
            logger.warning("Worker returned no identifiable state for bot job %s", job_id)
            return
        with Session(engine) as session:
            session.exec(
                update(BotJob)
                .where(
                    BotJob.id == job_id,
                    BotJob.status == BotJobStatus.QUEUED,
                )
                .values(
                    status=BotJobStatus.JOINING, error_message=None, updated_at=datetime.utcnow()
                )
            )
            session.commit()

    def handle_callback(self, result: dict) -> None:
        """Handle callback from bot worker when meeting ends."""
        bot_job_id = result.get("bot_job_id")
        event_id = result.get("event_id")
        callback_status = result.get("status", "failed")

        meeting_id = None
        with Session(engine) as session:
            if bot_job_id:
                job = session.get(BotJob, bot_job_id)
            elif event_id:
                job = session.exec(
                    select(BotJob)
                    .where(BotJob.calendar_event_id == event_id)
                    .order_by(BotJob.created_at.desc())
                ).first()
            else:
                logger.warning("handle_callback: no bot_job_id or event_id in payload")
                return

            if not job:
                logger.warning(
                    "handle_callback: BotJob not found bot_job_id=%s event_id=%s",
                    bot_job_id,
                    event_id,
                )
                return
            if event_id is not None and job.calendar_event_id != event_id:
                logger.warning("Ignored callback with mismatched event for bot job %s", job.id)
                return

            # One callback owns the terminal transition and its side effects.
            values = {
                "audio_url": result.get("audio_url"),
                "duration_seconds": result.get("duration_seconds"),
                "speakers_count": result.get("speakers_count"),
                "attendees": result.get("attendees", []),
                "ended_at": datetime.utcnow(),
                "updated_at": datetime.utcnow(),
                "status": BotJobStatus.COMPLETED
                if callback_status == "completed"
                else BotJobStatus.FAILED,
                "error_message": None
                if callback_status == "completed"
                else result.get("error_message", "Unknown error"),
            }
            changed = session.exec(
                update(BotJob)
                .where(
                    BotJob.id == job.id,
                    BotJob.status.notin_([BotJobStatus.COMPLETED, BotJobStatus.FAILED]),
                )
                .values(**values)
            )
            if not changed.rowcount:
                return
            event = session.get(CalendarEvent, job.calendar_event_id, with_for_update=True)
            if event and event.meeting_id is None and event.bot_status != BotStatus.COMPLETED:
                event.bot_status = (
                    BotStatus.COMPLETED if callback_status == "completed" else BotStatus.IDLE
                )
                event.updated_at = datetime.utcnow()
                if callback_status == "completed" and result.get("audio_url"):
                    from app.models import Meeting

                    # A failure creating/linking the recording must also roll back
                    # the terminal claim, so that a callback retry can recover.
                    meeting = Meeting(
                        title=event.title,
                        owner_id=event.user_id,
                        file_path=result["audio_url"],
                        source_type="bot",
                        status="processing",
                    )
                    session.add(meeting)
                    session.flush()
                    event.meeting_id = meeting_id = meeting.id
                session.add(event)
            session.commit()

        if meeting_id is not None:
            from app.worker import dispatch_pipeline

            dispatch_pipeline(meeting_id)

        logger.info(
            "handle_callback: processed bot_job_id=%s status=%s",
            bot_job_id,
            callback_status,
        )

    def get_jobs_for_event(self, event_id: int) -> list[BotJob]:
        """List bot jobs for a calendar event."""
        with Session(engine) as session:
            jobs = session.exec(
                select(BotJob)
                .where(BotJob.calendar_event_id == event_id)
                .order_by(BotJob.created_at.desc())
            ).all()
            return list(jobs)

    def get_job(self, job_id: int) -> Optional[BotJob]:
        """Get a single bot job by ID."""
        with Session(engine) as session:
            return session.get(BotJob, job_id)


bot_orchestration_service = BotOrchestrationService()
