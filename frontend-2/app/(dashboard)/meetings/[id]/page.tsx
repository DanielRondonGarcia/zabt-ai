// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua
"use client";

import { useState, useEffect, useLayoutEffect, useRef, useCallback, use } from "react";
import { useRouter } from "next/navigation";
import { usePostHog } from "posthog-js/react";
import { assignMeetingGroup, cancelMeetingProcessingRun, fetchCurrentUser, getGroups, getMeeting, getMeetingProcessingAudit, updateMeetingSummary, restoreMeetingSummary, Meeting, updateMeetingType, reExtractIntelligence, listLanguages, reprocessMeeting, reindexMeeting, resummarizeMeeting, type GroupSummary, type LanguageEntry } from "@/app/lib/api";
import type { MeetingProcessingAudit, MeetingType } from "@/app/lib/api";
import { ReTranscribeDialog } from "@/app/components/ReTranscribeDialog";
import { StatusBadge } from "@/app/components/status-badge";
import { Button } from "@/app/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/app/components/ui/tabs";
import { TranscriptViewer } from "@/app/components/transcript-viewer";
import { StickyMediaPlayer } from "@/app/components/sticky-media-player";
import { PaywallModal } from "@/app/components/paywall-modal";
import { getUserStage, getVisualOutcome, STAGE_LABELS, isActiveMeeting } from "@/app/lib/stage-utils";
import { ProgressSteps } from "@/app/components/ui/progress-steps";
import { TemplateSelector } from "@/app/components/template-selector";
import { Spinner } from "@/app/components/ui/spinner";
import { SummaryEditor } from "@/app/components/summary-editor";
import { exportPdf } from "@/app/lib/api";
import { MeetingAccessDialog } from "@/app/components/meeting-access-dialog";
import { MeetingChat } from "@/app/components/meeting-chat";
import { ShareEmailDialog } from "@/app/components/share-email-dialog";
import { ActionItemsList } from "@/app/components/action-items-list";
import { KeyQuestionsList } from "@/app/components/key-questions-list";
import { ChaptersList } from "@/app/components/chapters-list";
import { createMeetingPoller } from "@/app/lib/meeting-poller";
import { StructuredOutputRenderer } from "@/app/components/structured-output-renderer";
import { MeetingTypeSelector } from "@/app/components/meeting-type-selector";
import { MeetingGroupSelector } from "@/app/components/meeting-group-selector";
import { MeetingProcessingAuditCard } from "@/app/components/meeting-processing-audit";
import { useTranscriptStore } from "@/app/lib/use-transcript-store";
import { Separator } from "@/app/components/ui/separator";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";
import { Pencil, Download, Mail, Copy, FileText, FileDown, ChevronDown, Eye, RotateCcw, RefreshCw, Loader2, Languages, UserRound } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/app/components/ui/dropdown-menu";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const isPlaceholderSummary = (value: string | null | undefined) =>
  value?.trim().toLowerCase() === "summary could not be generated.";

const ROMAN_SPEAKER_COLORS: Record<string, string> = {
  SPEAKER_00: "bg-stone-500 text-white",
  SPEAKER_01: "bg-stone-600 text-white",
  SPEAKER_02: "bg-stone-700 text-white",
  SPEAKER_03: "bg-stone-400 text-stone-950",
};
const romanSpeakerColor = (s: string) =>
  ROMAN_SPEAKER_COLORS[s] ?? "bg-stone-200 text-stone-500";
const romanSpeakerLabel = (s: string) => {
  if (s === "SPEAKER_UNKNOWN") return "Unidentified speaker";
  const n = s.split("_")[1];
  return n !== undefined ? `Speaker ${parseInt(n) + 1}` : s;
};

type MeetingReindexPendingDetail = {
  code: "meeting_reindex_pending";
  meeting_id: number;
  group_id: number | null;
  message: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getMeetingReindexPending(error: unknown): MeetingReindexPendingDetail | null {
  if (!isRecord(error) || !isRecord(error.response) || !isRecord(error.response.data)) {
    return null;
  }

  const detail = error.response.data.detail;
  if (!isRecord(detail)) return null;

  const meetingId = detail.meeting_id;
  const groupId = detail.group_id;
  if (
    detail.code !== "meeting_reindex_pending"
    || typeof meetingId !== "number"
    || !Number.isSafeInteger(meetingId)
    || meetingId <= 0
    || (groupId !== null
      && (typeof groupId !== "number" || !Number.isSafeInteger(groupId) || groupId <= 0))
    || typeof detail.message !== "string"
  ) {
    return null;
  }

  return {
    code: "meeting_reindex_pending",
    meeting_id: meetingId,
    group_id: groupId,
    message: detail.message,
  };
}

type RomanRow = { speaker: string | null; text: string };

function parseRomanRows(text: string): RomanRow[] {
  // LLM preserves [SPEAKER_XX] markers from the source transcript. Split on
  // those boundaries so each speaker turn becomes its own row.
  const raw = text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const rows: RomanRow[] = [];
  for (const line of raw) {
    const m = /^\[(SPEAKER_[A-Z0-9_]+)\]\s*(.*)$/i.exec(line);
    if (m) {
      rows.push({ speaker: m[1].toUpperCase(), text: m[2].trim() });
    } else if (rows.length > 0) {
      // Continuation of the previous speaker's turn
      rows[rows.length - 1].text += (rows[rows.length - 1].text ? " " : "") + line;
    } else {
      rows.push({ speaker: null, text: line });
    }
  }
  return rows.filter((r) => r.text);
}

export default function MeetingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const posthog = usePostHog();
  const summaryViewedFiredRef = useRef(false);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"summary" | "transcript" | "structured" | "chat">("summary");
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [showShareDialog, setShowShareDialog] = useState(false);
  const [showAccessDialog, setShowAccessDialog] = useState(false);
  const [chatMeeting, setChatMeeting] = useState<number | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const offsets = useRef<Partial<Record<typeof activeTab, number>>>({});
  useLayoutEffect(() => {
    offsets.current = {};
  }, [id]);
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = offsets.current[activeTab] ?? 0;
  }, [activeTab, id]);
  function switchTab(next: typeof activeTab) {
    offsets.current[activeTab] = contentRef.current?.scrollTop ?? 0;
    setActiveTab(next);
  }
  const [chatSeek, setChatSeek] = useState<{ meetingId: number; seconds: number } | null>(null);
  const [reTranscribeOpen, setReTranscribeOpen] = useState(false);
  const [langCatalog, setLangCatalog] = useState<LanguageEntry[]>([]);
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [groupReindexPending, setGroupReindexPending] = useState(false);
  const [groupReindexRetrying, setGroupReindexRetrying] = useState(false);
  const [groupFeedback, setGroupFeedback] = useState<string | null>(null);
  const [isReindexing, setIsReindexing] = useState(false);
  const [reindexFeedback, setReindexFeedback] = useState<string | null>(null);
  const [reindexError, setReindexError] = useState<string | null>(null);
  const [transcriptView, setTranscriptView] = useState<"original" | "roman">("original");
  const [isReprocessing, setIsReprocessing] = useState(false);
  const [reprocessError, setReprocessError] = useState<string | null>(null);
  const [processingAudit, setProcessingAudit] = useState<MeetingProcessingAudit | null>(null);
  const [processingAuditLoading, setProcessingAuditLoading] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [isRetryingSummary, setIsRetryingSummary] = useState(false);
  const [retrySummaryError, setRetrySummaryError] = useState<string | null>(null);

  const setSeekRequest = useTranscriptStore((state) => state.setSeekRequest);
  const resetTranscriptMedia = useTranscriptStore((state) => state.reset);

  useEffect(() => {
    let isCurrent = true;
    fetchCurrentUser()
      .then(({ id }) => {
        if (isCurrent && Number.isSafeInteger(id) && id > 0) setCurrentUserId(id);
      })
      .catch(() => {
        if (isCurrent) setCurrentUserId(null);
      });
    return () => {
      isCurrent = false;
    };
  }, []);

  // Stub for user tier logic
  const isFreeTier = false;
  const mediaIdentity = meeting
    ? `${meeting.id}:${meeting.audio_url ?? meeting.file_path ?? ""}:${meeting.media_type ?? "audio"}`
    : null;
  const shouldMountMediaPlayer = Boolean(
    meeting
      && meeting.id === Number(id)
      && activeTab === "transcript"
      && meeting.status === "completed"
      && meeting.segments?.length
      && (meeting.audio_url || meeting.file_path)
  );
  const canEditMeeting = meeting?.can_edit === true;
  const canEditContent = meeting?.can_edit_content === true || canEditMeeting;
  const canShareMeeting = meeting?.can_share_email === true;
  const canReTranscribeMeeting = meeting?.can_retranscribe === true;
  const canReprocessMeeting = meeting?.can_reprocess === true;
  const canCancelProcessing = Boolean(
    meeting
      && currentUserId !== null
      && Number.isSafeInteger(currentUserId)
      && currentUserId > 0
      && meeting.owner_id !== undefined
      && Number.isSafeInteger(meeting.owner_id)
      && meeting.owner_id === currentUserId,
  );
  const activeProcessingRun = currentUserId !== null
    && Number.isSafeInteger(currentUserId)
    && currentUserId > 0
    && meeting !== null
    && meeting.owner_id != null
    && Number.isSafeInteger(meeting.owner_id)
    && meeting.owner_id > 0
    && meeting.owner_id === currentUserId
    && processingAudit !== null
    && processingAudit.meeting_id === meeting.id
    && Array.isArray(processingAudit.runs)
    ? processingAudit.runs.find(
        (run) => run.meeting_id === meeting.id
          && Number.isSafeInteger(run.id)
          && run.id > 0
          && (run.status === "queued" || run.status === "running"),
      ) ?? null
    : null;
  const assignableGroups = groups.filter(
    (group) => group.can_edit || group.id === meeting?.group_id,
  );

  useEffect(() => {
    resetTranscriptMedia(mediaIdentity);
    return () => resetTranscriptMedia(null);
  }, [id, mediaIdentity, resetTranscriptMedia]);

  useEffect(() => {
    if (!shouldMountMediaPlayer) {
      resetTranscriptMedia(null);
    }
  }, [resetTranscriptMedia, shouldMountMediaPlayer]);


  const handleMeetingTypeChange = async (newType: MeetingType) => {
    if (!meeting) return;
    try {
      await updateMeetingType(meeting.id, newType);
      setMeeting((m) => m ? { ...m, meeting_type: newType } : m);
    } catch (err) {
      console.error("Failed to update meeting type:", err);
    }
  };

  const handleGroupChange = async (groupId: number | null) => {
    if (!meeting) return;
    setGroupSaving(true);
    setGroupError(null);
    setGroupFeedback(null);
    setGroupReindexPending(false);
    try {
      const updated = await assignMeetingGroup(meeting.id, groupId);
      setMeeting(updated);
    } catch (err) {
      console.error("Failed to update meeting group:", err);
      const pending = getMeetingReindexPending(err);
      if (pending && pending.meeting_id === meeting.id && pending.group_id === groupId) {
        setMeeting((current) => current ? { ...current, group_id: pending.group_id } : current);
        setGroupReindexPending(true);
      } else {
        setGroupReindexPending(false);
      }
      setGroupError(getRequestErrorMessage(err, "The meeting group could not be updated."));
    } finally {
      setGroupSaving(false);
    }
  };

  const handleRetryGroupReindex = async () => {
    if (!meeting || groupReindexRetrying) return;
    setGroupReindexRetrying(true);
    setGroupError(null);
    setGroupFeedback(null);
    try {
      await reindexMeeting(meeting.id);
      try {
        const updated = await getMeeting(meeting.id);
        setMeeting(updated);
        setGroupReindexPending(false);
        setGroupFeedback("The meeting index refresh was queued.");
      } catch (err) {
        setGroupError(getRequestErrorMessage(
          err,
          "The meeting index was queued, but the meeting assignment could not be refreshed. Please retry.",
        ));
      }
    } catch (err) {
      setGroupError(getRequestErrorMessage(err, "The meeting index could not be queued. Please retry."));
    } finally {
      setGroupReindexRetrying(false);
    }
  };

  const handleRetryExtraction = async () => {
    if (!meeting) return;
    try {
      await reExtractIntelligence(meeting.id);
    } catch (err) {
      console.error("Failed to retry extraction:", err);
    }
  };

  useEffect(() => {
    listLanguages().then(setLangCatalog).catch(() => {});
    getGroups()
      .then(setGroups)
      .catch(() => setGroupError("Groups could not be loaded."))
      .finally(() => setGroupsLoading(false));
  }, []);

  const langDisplayName = (code: string | null | undefined) =>
    code ? langCatalog.find((e) => e.code === code)?.display_name ?? code : null;

  const pollerRef = useRef<ReturnType<typeof createMeetingPoller<Meeting>> | null>(null);
  const auditGeneration = useRef(0);
  const activeMeetingId = useRef<number | null>(null);

  const refreshProcessingAudit = useCallback(async (meetingId = Number(id)) => {
    if (!Number.isFinite(meetingId) || meetingId !== Number(id) || activeMeetingId.current !== meetingId) return;
    const generation = ++auditGeneration.current;
    setProcessingAuditLoading(true);
    try {
      const audit = await getMeetingProcessingAudit(meetingId);
      if (auditGeneration.current === generation) setProcessingAudit(audit);
    } catch {
      if (auditGeneration.current === generation) setProcessingAudit(null);
    } finally {
      if (auditGeneration.current === generation) setProcessingAuditLoading(false);
    }
  }, [id]);

  const startPolling = useCallback(() => pollerRef.current?.start(), []);
  const stopPolling = useCallback(() => pollerRef.current?.stop(), []);

  useEffect(() => {
    let current = true;
    const auditRef = auditGeneration;
    const activeRef = activeMeetingId;
    activeRef.current = Number(id);
    const poller = createMeetingPoller({
      request: () => getMeeting(Number(id)),
      onMeeting: (data) => {
        setMeeting(data);
        void refreshProcessingAudit(data.id);
        return isActiveMeeting(data);
      },
    });
    pollerRef.current = poller;
    const load = async () => {
      try {
        let data: Meeting;
        try {
          data = await getMeeting(Number(id));
        } catch (e) {
          if (id === "999") {
            const mockRes = await fetch("/mocks/transcript_mock.json");
            data = await mockRes.json();
          } else {
            throw e;
          }
        }
        if (!current) return;
        setMeeting(data);
        setLoading(false);
        void refreshProcessingAudit(data.id);
        if (isActiveMeeting(data)) poller.start();
      } catch {
        if (!current) return;
        setError("Meeting not found or you don't have access to it.");
        setLoading(false);
      }
    };
    void load();
    return () => {
      current = false;
      auditRef.current++;
      activeRef.current = null;
      poller.stop();
      if (pollerRef.current === poller) pollerRef.current = null;
    };
  }, [id, refreshProcessingAudit]);

  const getRequestErrorMessage = (err: unknown, fallback: string) => {
    if (typeof err === "object" && err !== null && "response" in err) {
      const response = (err as { response?: { data?: { detail?: unknown } } }).response;
      if (typeof response?.data?.detail === "string") return response.data.detail;
      if (typeof response?.data?.detail === "object" && response.data.detail !== null && "message" in response.data.detail) {
        const message = (response.data.detail as { message?: unknown }).message;
        if (typeof message === "string") return message;
      }
    }
    return err instanceof Error && err.message ? err.message : fallback;
  };

  const handleReprocess = async (mode: "resume" | "restart" = "resume") => {
    if (!meeting || isReprocessing) return;
    setIsReprocessing(true);
    setReprocessError(null);
    try {
      const updated = await reprocessMeeting(meeting.id, mode);
      setMeeting(updated);
      setTranscriptView("original");
      setError(null);
      void refreshProcessingAudit(updated.id);
      stopPolling();
      startPolling();
    } catch (err) {
      setReprocessError(getRequestErrorMessage(
        err,
        "The meeting could not be reprocessed. Confirm the stored media file still exists, then try again.",
      ));
    } finally {
      setIsReprocessing(false);
    }
  };

  const refreshMeetingAndAudit = async (meetingId: number) => {
    await Promise.all([
      getMeeting(meetingId).then(setMeeting).catch(() => undefined),
      refreshProcessingAudit(meetingId),
    ]);
  };

  const handleReindexMeeting = async () => {
    if (!meeting || !canEditMeeting || isReindexing || isActiveMeeting(meeting)) return;

    setIsReindexing(true);
    setReindexError(null);
    setReindexFeedback(null);
    try {
      await reindexMeeting(meeting.id);
      await refreshMeetingAndAudit(meeting.id);
      setReindexFeedback("Vector reindex queued.");
    } catch (err) {
      setReindexError(getRequestErrorMessage(err, "The meeting vectors could not be queued for reindexing."));
    } finally {
      setIsReindexing(false);
    }
  };

  const handleCancelProcessing = async () => {
    if (!meeting || !canCancelProcessing || !activeProcessingRun || isCancelling) return;

    const runId = activeProcessingRun.id;
    setIsCancelling(true);
    setCancelError(null);
    try {
      await cancelMeetingProcessingRun(meeting.id, runId);
      setCancelDialogOpen(false);
      await refreshMeetingAndAudit(meeting.id);
    } catch (err) {
      const status = isRecord(err) && isRecord(err.response) ? err.response.status : null;
      if (status === 409) {
        await refreshMeetingAndAudit(meeting.id);
        setCancelDialogOpen(false);
        setCancelError("This processing run is no longer active. We attempted to refresh the meeting and processing state; verify the displayed status before taking further action.");
      } else {
        setCancelDialogOpen(false);
        setCancelError(getRequestErrorMessage(err, "The processing run could not be cancelled. Please try again."));
      }
    } finally {
      setIsCancelling(false);
    }
  };

  const handleRetrySummary = async () => {
    if (!meeting || isRetryingSummary || !isPlaceholderSummary(meeting.summary_text)) return;
    setIsRetryingSummary(true);
    setRetrySummaryError(null);
    try {
      // Summary-only retry via the existing summarize endpoint: no
      // retranscription and no automatic data reset.
      await resummarizeMeeting(meeting.id, meeting.template_id ?? undefined);
      setMeeting((m) => m ? { ...m, status: "processing", sub_status: "summarizing" } : m);
      startPolling();
      posthog?.capture("summary_retry", { meeting_id: meeting.id });
    } catch (err) {
      setRetrySummaryError(getRequestErrorMessage(err, "The summary retry could not be started. Please try again."));
    } finally {
      setIsRetryingSummary(false);
    }
  };

  // Warn before navigating away with unsaved edits
  useEffect(() => {
    if (!isEditing) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isEditing]);

  const handleSaveSummary = async (markdown: string) => {
    if (!meeting) return;
    setIsSaving(true);
    try {
      const result = await updateMeetingSummary(meeting.id, markdown);
      setMeeting((m) =>
        m
          ? {
              ...m,
              summary_text: result.summary_text,
              original_summary_text: result.original_summary_text,
              summary_edited: result.summary_edited,
            }
          : m
      );
      setIsEditing(false);
      posthog?.capture("summary_edited", { meeting_id: meeting.id });
    } catch {
      // Could add error toast here in the future
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestoreSummary = async () => {
    if (!meeting) return;
    try {
      const result = await restoreMeetingSummary(meeting.id);
      setMeeting((m) =>
        m
          ? {
              ...m,
              summary_text: result.summary_text,
              original_summary_text: result.original_summary_text,
              summary_edited: result.summary_edited,
            }
          : m
      );
      setShowOriginal(false);
      posthog?.capture("summary_restored", { meeting_id: meeting.id });
    } catch {
      // Could add error toast here in the future
    }
  };

  if (loading) {
    return (
      <div className="px-6 py-12 flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Spinner className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground font-medium">Loading meeting…</p>
        </div>
      </div>
    );
  }

  if (error || !meeting) {
    return (
      <div className="px-6 py-12 text-center">
        <p className="text-red-600 mb-4">{error ?? "Meeting not found."}</p>
        <Button onClick={() => router.push("/")}>Back to home</Button>
      </div>
    );
  }

  const isActive = isActiveMeeting(meeting);
  const userStage = getUserStage(meeting);
  const visualOutcome = getVisualOutcome(meeting);
  const visualCancelled = meeting.status === "completed" && visualOutcome === "cancelled";
  const visualFailed = meeting.status === "completed" && visualOutcome === "error";
  const visualFallback = meeting.visual_breakdown_status === "fallback"
    || meeting.visual_breakdown_status === "skipped";
  const formattedDate = new Date(meeting.created_at).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric'
  });

  const formatDuration = (seconds: number | null) => {
    if (!seconds) return "Unknown duration";
    const m = Math.floor(seconds / 60);
    return `${m} min`;
  };

  const canExportSummary = Boolean(meeting.summary_text) && !isPlaceholderSummary(meeting.summary_text);
  const transcriptSegmentCount = meeting.segments?.length ?? 0;
  const hasTranscriptText = Boolean(meeting.transcript_text?.trim());

  return (
    <div className="relative flex flex-col h-full overflow-hidden">
      {/* Fixed header + tabs area */}
      <div className="shrink-0 max-h-[55%] overflow-y-auto px-4 pt-4 pb-3 sm:px-6 space-y-3 border-b border-border bg-background">
        {/* Row 1: Title + Status + Meeting Type */}
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 grow basis-[36rem]">
            <div className="flex items-center gap-3 mb-1">
              <h1 className="text-lg font-semibold text-foreground truncate">{meeting.title}</h1>
              <StatusBadge status={meeting.status} subStatus={meeting.sub_status} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {meeting.speakers && Object.keys(meeting.speakers).length > 0 && (
                <>
                  <span className="max-w-full truncate text-foreground/70 font-medium">
                    {Object.values(meeting.speakers).map((s) => s.name).join(", ")}
                  </span>
                  <span className="text-border">·</span>
                </>
              )}
              <span>{formattedDate}</span>
              <span className="text-border">·</span>
              <span>{formatDuration(meeting.duration_seconds)}</span>
              {meeting.transcription_type === "medical" && (
                <>
                  <span className="text-border">·</span>
                  <span className="text-xs font-medium text-primary">Medical</span>
                </>
              )}
              {meeting.requested_language && (
                <>
                  <span className="text-border">·</span>
                  <span className="rounded-4xl bg-stone-100 px-3 py-1 text-xs font-medium text-stone-700">
                    Transcribed as: {langDisplayName(meeting.requested_language)}
                  </span>
                </>
              )}
              <span className="text-border">·</span>
              <MeetingGroupSelector
                value={meeting.group_id ?? null}
                groups={assignableGroups}
                loading={groupsLoading}
                saving={groupSaving}
                error={groupError}
                feedback={groupFeedback}
                onRetry={groupReindexPending ? handleRetryGroupReindex : undefined}
                retrying={groupReindexRetrying}
                editable={canEditMeeting}
                onChange={handleGroupChange}
              />
            </div>
          </div>
          {meeting.can_manage_access && <Button type="button" variant="outline" size="sm" onClick={() => setShowAccessDialog(true)}>Manage access</Button>}
          {canEditMeeting && !isActive && !groupReindexPending && (
            <div className="flex flex-col items-end gap-1">
              <Button
                variant="outline"
                size="sm"
                onClick={handleReindexMeeting}
                disabled={isReindexing || groupSaving || groupReindexRetrying}
              >
                {isReindexing ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                )}
                {isReindexing ? "Queueing…" : "Reindex vectors"}
              </Button>
              {reindexFeedback && (
                <p role="status" className="max-w-64 text-right text-xs text-muted-foreground">
                  {reindexFeedback}
                </p>
              )}
              {reindexError && (
                <p role="alert" className="max-w-64 text-right text-xs text-destructive">
                  {reindexError}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Meeting-wide status banners — rendered above tabs so they're visible regardless of active tab */}
        {isActive && (
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-lg px-5 py-4 text-sm text-amber-800 dark:text-amber-200 space-y-3">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Loader2 className="size-4 animate-spin text-amber-600 dark:text-amber-300" />
                <p className="font-medium">
                   {meeting.status === "processing" && meeting.sub_status
                     ? STAGE_LABELS[userStage]
                    : "Processing your meeting…"}
                </p>
              </div>
              <p className="text-amber-700 dark:text-amber-300">
                This page will update automatically. Transcription and summarization may take a few
                minutes depending on file length.
              </p>
            </div>
             <ProgressSteps currentStage={userStage} />
          </div>
        )}

        {meeting.status === "failed" && (
          <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800/60 rounded-lg px-5 py-4 text-sm text-red-800 dark:text-red-200 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-medium mb-1">Processing failed</p>
                <p className="text-red-700 dark:text-red-300">
                  {meeting.sub_status || "The AI pipeline encountered an error for this meeting. Partial results may be available below."}
                </p>
              </div>
              {canReprocessMeeting && <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 border-red-300 bg-white text-red-800 hover:bg-red-100 hover:text-red-900 dark:border-red-700/60 dark:bg-red-950/40 dark:text-red-200 dark:hover:bg-red-900/50 dark:hover:text-red-100"
                onClick={() => handleReprocess("resume")}
                disabled={isReprocessing}
              >
                {isReprocessing ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
                Resume processing
              </Button>}
            </div>
            {canReprocessMeeting && (
              <p className="text-xs text-red-700 dark:text-red-300">
                Resume continues from the last durable stage and keeps the existing transcript.{" "}
                <button
                  type="button"
                  className="underline underline-offset-2 disabled:opacity-60"
                  onClick={() => handleReprocess("restart")}
                  disabled={isReprocessing}
                >
                  Start over instead
                </button>
              </p>
            )}
            {reprocessError && (
              <p className="rounded-lg border border-red-200 bg-white px-3 py-2 text-red-700 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300">
                {reprocessError}
              </p>
            )}
          </div>
        )}

        {(visualCancelled || visualFailed) && (
          <div
            role={visualFailed ? "alert" : "status"}
            className={visualFailed
              ? "rounded-lg border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800 dark:border-red-800/60 dark:bg-red-950/30 dark:text-red-200"
              : "rounded-lg border border-stone-200 bg-stone-50 px-5 py-4 text-sm text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"}
          >
            <p className="font-medium">
              {visualCancelled ? "Visual analysis cancelled" : "Visual analysis failed"}
            </p>
            <p className="mt-1">
              {visualCancelled ? "The meeting and media remain available." : "Visual analysis did not complete. The meeting and media remain available."}
              {canExportSummary ? " The summary remains available." : " No summary is available yet."}
            </p>
          </div>
        )}

        {((activeProcessingRun && canCancelProcessing) || cancelError) && (
          <div className="flex flex-wrap items-center gap-3">
            <AlertDialog
              open={cancelDialogOpen && canCancelProcessing}
              onOpenChange={(open) => {
                if (!isCancelling && canCancelProcessing) setCancelDialogOpen(open);
              }}
            >
              {activeProcessingRun && canCancelProcessing && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCancelError(null);
                    setCancelDialogOpen(true);
                  }}
                  disabled={isCancelling}
                >
                  Cancel processing
                </Button>
              )}
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Cancel processing?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Cancelling asks the worker to stop future processing. Already-committed work may remain, and an in-flight provider call may finish before cancellation takes effect.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={isCancelling}>Keep processing</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={handleCancelProcessing}
                    loading={isCancelling}
                    disabled={!activeProcessingRun || !canCancelProcessing || isCancelling}
                  >
                    Confirm cancellation
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            {cancelError && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {cancelError}
              </p>
            )}
          </div>
        )}

        {/* Row 2: Tabs only — clean, no action buttons here */}
        <Tabs
          className="overflow-x-auto"
          value={activeTab}
          onValueChange={(value) => {
            if (value === "chat") setChatMeeting(meeting.id);
            setChatSeek(null);
            switchTab(value as typeof activeTab);
            if (value === "summary" && !summaryViewedFiredRef.current && meeting) {
              posthog?.capture('summary_viewed', { meeting_id: meeting.id });
              summaryViewedFiredRef.current = true;
            }
          }}
        >
          <TabsList className="gap-1 p-1 group-data-horizontal/tabs:h-10 [&_button]:px-1.5 [&_button]:text-xs sm:[&_button]:px-3 sm:[&_button]:text-sm">
            <TabsTrigger value="summary">Summary</TabsTrigger>
            <TabsTrigger value="transcript">Transcript</TabsTrigger>
            <TabsTrigger value="structured">Structured Output</TabsTrigger>
            <TabsTrigger value="chat">AI Chat</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Scrollable content area */}
      <div
        ref={contentRef}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="space-y-4 px-4 py-5 sm:px-6">
          <MeetingProcessingAuditCard audit={processingAudit} loading={processingAuditLoading} />

          {/* Mount on first visit, then preserve the private thread and draft only for this meeting. */}
          {(chatMeeting === meeting.id || activeTab === "chat") && meeting.id === Number(id) && (
            <div hidden={activeTab !== "chat"}>
              <MeetingChat
                key={meeting.id}
                meetingId={meeting.id}
                canSeek={Boolean(meeting.status === "completed" && meeting.segments?.length && (meeting.audio_url || meeting.file_path))}
                onSeek={(seconds) => {
                  offsets.current.transcript = 0;
                  setChatSeek({ meetingId: meeting.id, seconds });
                  switchTab("transcript");
                }}
              />
            </div>
          )}

          {/* Summary Tab Content */}
          {activeTab === "summary" && (
            <div className="space-y-4">
              {/* Summary Toolbar — uniform bar with all actions */}
              {meeting.status === "completed" && !isEditing && !showOriginal && (
                <div className="flex items-center gap-1 rounded-lg bg-muted/50 border border-border px-1.5 py-1">
                   {canEditContent && <Button variant="ghost" size="sm" onClick={() => setIsEditing(true)} disabled={isActive}>
                     <Pencil className="size-3.5" />
                     Edit
                   </Button>}
                  <Separator orientation="vertical" className="h-4 mx-0.5" />
                  {canExportSummary && (
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" disabled={isActive} />}>
                      <Download className="size-3.5" />
                      Export
                      <ChevronDown className="size-3" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onClick={() => { navigator.clipboard.writeText(meeting.summary_text!); }}>
                        <Copy className="size-3.5" />
                        Copy to clipboard
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => {
                        const blob = new Blob([meeting.summary_text!], { type: "text/plain" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url; a.download = `${meeting.title}-summary.txt`; a.click();
                        URL.revokeObjectURL(url);
                      }}>
                        <FileText className="size-3.5" />
                        Download text
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={async () => {
                        try { await exportPdf(meeting.id, "summary"); posthog?.capture('summary_exported', { meeting_id: meeting.id }); }
                        catch { alert("Failed to download PDF."); }
                      }}>
                        <FileDown className="size-3.5" />
                        Download PDF
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  )}
                  <Separator orientation="vertical" className="h-4 mx-0.5" />
                   {canEditMeeting && <TemplateSelector
                    meetingId={meeting.id}
                    currentTemplateId={meeting.template_id}
                    currentTemplateName={meeting.template_name}
                    onResummarizeStarted={() => {
                      setMeeting((m) => m ? { ...m, status: "processing", sub_status: "summarizing" } : m);
                      startPolling();
                    }}
                    disabled={isActive}
                   />}
                   {canEditMeeting && meeting.summary_edited && meeting.original_summary_text && (
                    <>
                      <Separator orientation="vertical" className="h-4 mx-0.5" />
                      <Button variant="ghost" size="sm" onClick={() => setShowOriginal(true)}>
                        <Eye className="size-3.5" />
                        View original
                      </Button>
                    </>
                  )}
                  <div className="flex-1" />
                  <Separator orientation="vertical" className="h-4 mx-0.5" />
                   {canShareMeeting && <Button variant="ghost" size="sm" onClick={() => setShowShareDialog(true)}>
                     <Mail className="size-3.5" />
                     Share
                   </Button>}
                </div>
              )}
              {/* Viewing original — show restore bar */}
              {meeting.status === "completed" && !isEditing && showOriginal && (
                <div className="flex items-center gap-1 rounded-lg bg-muted/50 border border-border px-1.5 py-1">
                  <Button variant="ghost" size="sm" onClick={() => setShowOriginal(false)}>
                    <Eye className="size-3.5" />
                    View current
                  </Button>
                  <Separator orientation="vertical" className="h-4 mx-0.5" />
                   {canEditMeeting && <Button variant="ghost" size="sm" className="text-primary" onClick={handleRestoreSummary}>
                    <RotateCcw className="size-3.5" />
                    Restore original
                   </Button>}
                </div>
              )}

              {/* Editor or read-only content */}
              {isEditing && canEditContent ? (
                <SummaryEditor
                  initialContent={meeting.summary_text ?? ""}
                  onSave={handleSaveSummary}
                  onCancel={() => setIsEditing(false)}
                  saving={isSaving}
                />
              ) : showOriginal && meeting.original_summary_text ? (
                <div className="bg-stone-50 rounded-lg border border-stone-200 p-6">
                  <p className="text-xs font-medium text-stone-400 uppercase tracking-wide mb-4">Original AI Summary</p>
                  <div className="prose prose-stone max-w-none prose-headings:font-semibold prose-h1:text-xl prose-h2:text-lg prose-h3:text-base prose-p:text-stone-700 prose-p:leading-relaxed">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{meeting.original_summary_text}</ReactMarkdown>
                  </div>
                </div>
              ) : meeting.summary_text && !isPlaceholderSummary(meeting.summary_text) ? (
                <div className="bg-white rounded-lg border border-stone-200 p-6">
                  <div className="prose prose-stone max-w-none prose-headings:font-semibold prose-h1:text-xl prose-h2:text-lg prose-h3:text-base prose-p:text-stone-700 prose-p:leading-relaxed">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{meeting.summary_text}</ReactMarkdown>
                  </div>
                </div>
              ) : isPlaceholderSummary(meeting.summary_text) ? (
                <div className="bg-white rounded-lg border border-stone-200 p-6">
                  <p className="text-sm font-semibold text-foreground">Summary unavailable</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    The summary could not be generated for this meeting. You can retry it
                    without retranscribing the recording.
                  </p>
                  {meeting.status === "completed" && canEditMeeting && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3 text-primary"
                      onClick={handleRetrySummary}
                      disabled={isRetryingSummary}
                    >
                      {isRetryingSummary ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                      )}
                      {isRetryingSummary ? "Starting…" : "Retry summary"}
                    </Button>
                  )}
                  {retrySummaryError && (
                    <p role="alert" className="mt-2 text-sm text-destructive">
                      {retrySummaryError}
                    </p>
                  )}
                </div>
              ) : (
                <div className="bg-white rounded-lg border border-stone-200 p-6">
                  <p className="text-sm text-stone-400 italic">No summary available yet.</p>
                   {meeting.status === "completed" && canEditMeeting && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="mt-3 text-primary"
                      onClick={() => setIsEditing(true)}
                    >
                      <Pencil className="size-3.5" />
                      Write a summary
                    </Button>
                  )}
                </div>
              )}

              {meeting.action_items_text && (
                <section className="bg-white rounded-lg border border-stone-200 p-6">
                  <div className="prose prose-stone max-w-none prose-headings:font-semibold prose-h1:text-xl prose-h2:text-lg prose-h3:text-base prose-p:text-stone-700 prose-p:leading-relaxed">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{meeting.action_items_text}</ReactMarkdown>
                  </div>
                </section>
              )}

              {visualFallback && (
                <div className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-3 text-sm text-stone-600">
                  Visual context was unavailable for this meeting.
                  {canExportSummary
                    ? " The summary uses transcript evidence only."
                    : " A summary retry can use the available transcript evidence."}
                </div>
              )}

              {meeting.highlights && meeting.highlights.length > 0 && (
                <div className="space-y-4">
                  {meeting.highlights.some((h) => h.highlight_type === "action_item") && (
                    <div className="bg-white rounded-lg border border-stone-200 p-6">
                      <ActionItemsList
                        highlights={meeting.highlights}
                        onTimestampClick={(seconds) => setSeekRequest(seconds)}
                      />
                    </div>
                  )}
                  {meeting.highlights.some((h) => h.highlight_type === "key_question") && (
                    <div className="bg-white rounded-lg border border-stone-200 p-6">
                      <KeyQuestionsList
                        highlights={meeting.highlights}
                        onTimestampClick={(seconds) => setSeekRequest(seconds)}
                      />
                    </div>
                  )}
                  {meeting.highlights.some((h) => h.highlight_type === "chapter") && (
                    <div className="bg-white rounded-lg border border-stone-200 p-6">
                      <ChaptersList
                        highlights={meeting.highlights}
                        onTimestampClick={(seconds) => setSeekRequest(seconds)}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Structured Output Tab Content */}
          {activeTab === "structured" && (
            <div className="space-y-4">
              {/* Structured output toolbar — same bar style */}
              {meeting.status === "completed" && canEditMeeting && (
                <div className="flex items-center gap-1 rounded-lg bg-muted/50 border border-border px-1.5 py-1">
                  <MeetingTypeSelector
                    value={(meeting.meeting_type as MeetingType) || "generic"}
                    onChange={handleMeetingTypeChange}
                    size="sm"
                  />
                  <Separator orientation="vertical" className="h-4 mx-0.5" />
                  <Button variant="ghost" size="sm" onClick={handleRetryExtraction}>
                    <RefreshCw className="size-3.5" />
                    Re-extract
                  </Button>
                </div>
              )}
              <div className="bg-white rounded-lg border border-stone-200 p-6">
                <StructuredOutputRenderer
                  data={meeting.structured_output || null}
                  status={meeting.structured_output_status || "pending"}
                  layoutHint={meeting.layout_hint || "list"}
                  meetingType={(meeting.meeting_type as MeetingType) || "generic"}
                   onRetry={canEditMeeting ? handleRetryExtraction : undefined}
                />
              </div>
            </div>
          )}

          {/* Transcript Tab Content */}
          {activeTab === "transcript" && (
            <div className="space-y-4">
              {/* Transcript toolbar — wraps so actions remain usable on narrow screens */}
              {meeting.status === "completed" && meeting.segments && meeting.segments.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/50 px-1.5 py-1">
                  <Button variant="ghost" size="sm" onClick={async () => {
                    try { await exportPdf(meeting.id, "transcript"); posthog?.capture("transcript_exported", { meeting_id: meeting.id }); }
                    catch { alert("Failed to download PDF."); }
                  }}>
                    <FileDown className="size-3.5" />
                    Download PDF
                  </Button>
                  <div className="flex-1" />
                  {/* Roman script toggle — only shown when transliteration is available */}
                  {meeting.transliterated_text && (
                    <div role="group" aria-label="Transcript script" className="inline-flex gap-1 rounded-lg border border-border bg-background p-1 mr-1">
                      <button
                        type="button"
                        aria-pressed={transcriptView === "original"}
                        onClick={() => setTranscriptView("original")}
                        className={`rounded-lg px-3 py-1 text-sm font-medium transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                          transcriptView === "original"
                            ? "bg-foreground text-background"
                            : "text-muted-foreground hover:bg-accent"
                        }`}
                      >
                        Original
                      </button>
                      <button
                        type="button"
                        aria-pressed={transcriptView === "roman"}
                        onClick={() => setTranscriptView("roman")}
                        className={`rounded-lg px-3 py-1 text-sm font-medium transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                          transcriptView === "roman"
                            ? "bg-foreground text-background"
                            : "text-muted-foreground hover:bg-accent"
                        }`}
                      >
                        Roman
                      </button>
                    </div>
                  )}
                  {canShareMeeting && <Button variant="ghost" size="sm" onClick={() => setShowShareDialog(true)}>
                    <Mail className="size-3.5" />
                    Share
                  </Button>}
                  <Separator orientation="vertical" className="h-4 mx-0.5" />
                  {canReTranscribeMeeting && <Button variant="ghost" size="sm" onClick={() => setReTranscribeOpen(true)} disabled={isActive}>
                    Re-transcribe
                  </Button>}
                </div>
              )}
              <div className={`grid min-w-0 gap-4 lg:gap-6 ${shouldMountMediaPlayer ? "lg:grid-cols-[minmax(0,1.65fr)_minmax(20rem,0.85fr)]" : "lg:grid-cols-1"}`}>
                {shouldMountMediaPlayer && (
                  <section aria-labelledby="meeting-recording-heading" className="min-w-0 space-y-3">
                    <div>
                      <h2 id="meeting-recording-heading" className="text-lg font-semibold text-foreground">Recording</h2>
                      <p className="mt-1 text-sm text-muted-foreground">Follow the transcript while you watch or listen.</p>
                    </div>
                    <StickyMediaPlayer
                      key={mediaIdentity}
                      meeting={meeting}
                      initialSeconds={chatSeek?.meetingId === meeting.id ? chatSeek.seconds : undefined}
                    />
                  </section>
                )}

                <aside
                  aria-labelledby="meeting-transcript-heading"
                  className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card lg:h-[calc(100vh-15rem)] lg:min-h-[24rem] lg:max-h-[calc(100vh-15rem)]"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-4 sm:px-5">
                    <div className="min-w-0">
                      <h2 id="meeting-transcript-heading" className="text-lg font-semibold text-foreground">Transcript</h2>
                      <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
                        {transcriptSegmentCount > 0
                          ? `${transcriptSegmentCount} ${transcriptSegmentCount === 1 ? "segment" : "segments"}`
                          : hasTranscriptText
                            ? "Text transcript without timestamped segments"
                            : "No transcript available yet"}
                      </p>
                    </div>
                    {shouldMountMediaPlayer && (
                      <span className="shrink-0 rounded-4xl border border-border bg-muted/50 px-2.5 py-1 text-xs font-medium text-muted-foreground">
                        Synced to recording
                      </span>
                    )}
                  </div>

                  <div data-transcript-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain motion-safe:scroll-smooth px-4 sm:px-5">
                    {meeting.segments && meeting.segments.length > 0 ? (
                      transcriptView === "roman" && meeting.transliterated_text ? (
                        (() => {
                          const rows = parseRomanRows(meeting.transliterated_text);
                          const hasSpeakers = rows.some((r) => r.speaker);
                          return (
                            <article className="space-y-5 py-4">
                              {/* Info chip — uses muted tokens per design system */}
                              <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/50 px-3.5 py-2.5">
                                <Languages className="mt-0.5 size-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                                <p className="text-xs leading-relaxed text-muted-foreground">
                                  Roman transliteration — speaker attribution preserved, no timestamps.
                                </p>
                              </div>

                              {hasSpeakers ? (
                                <div className="divide-y divide-border">
                                  {rows.map((row, i) => {
                                    const speaker = row.speaker ?? "SPEAKER_UNKNOWN";
                                    const label = romanSpeakerLabel(speaker);
                                    const isUnknown = speaker === "SPEAKER_UNKNOWN";
                                    return (
                                      <div
                                        key={i}
                                        className="flex min-w-0 gap-3 border-b border-border py-4 last:border-none"
                                      >
                                        <div className="flex-shrink-0 pt-0.5">
                                          <div
                                            className={`flex size-8 items-center justify-center rounded-full text-sm font-semibold ${romanSpeakerColor(speaker)}`}
                                          >
                                            {isUnknown ? (
                                              <UserRound className="size-3.5" aria-hidden="true" />
                                            ) : (
                                              label.charAt(label.indexOf(" ") + 1)
                                            )}
                                          </div>
                                        </div>
                                        <div className="min-w-0 flex-1">
                                          <div className="mb-1 flex items-baseline gap-2">
                                            <span className="text-sm font-medium text-foreground">
                                              {label}
                                            </span>
                                          </div>
                                          <p className="break-words whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                                            {row.text}
                                          </p>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <div className="space-y-4 text-sm leading-relaxed text-foreground">
                                  {rows.map((row, i) => (
                                    <p key={i} className="break-words whitespace-pre-wrap">
                                      {row.text}
                                    </p>
                                  ))}
                                </div>
                              )}
                            </article>
                          );
                        })()
                      ) : (
                        <TranscriptViewer segments={meeting.segments} isFreeTier={isFreeTier} />
                      )
                    ) : (
                      <TranscriptViewer
                        segments={meeting.segments ?? []}
                        transcriptText={meeting.transcript_text}
                        isFreeTier={isFreeTier}
                      />
                    )}
                  </div>
                </aside>
              </div>
              {isFreeTier && <PaywallModal />}
            </div>
          )}
        </div>

      </div>

      {meeting.can_manage_access && showAccessDialog && <MeetingAccessDialog key={meeting.id} meetingId={meeting.id} open={showAccessDialog} onOpenChange={setShowAccessDialog} />}

      {/* Share via Email Dialog */}
      <ShareEmailDialog
        meetingId={meeting.id}
        attendees={[]}
        open={showShareDialog && canShareMeeting}
        onOpenChange={setShowShareDialog}
      />

      {/* Re-transcribe Dialog */}
      <ReTranscribeDialog
        meetingId={meeting.id}
        currentLanguage={meeting.requested_language ?? null}
        open={reTranscribeOpen && canReTranscribeMeeting}
        onClose={() => setReTranscribeOpen(false)}
        onDispatched={(newLanguage) => {
          // Optimistically flip to queued so the progress banner appears immediately
          // and clear stale transcript content. Polling picks up real state from the API.
          setMeeting((m) =>
            m
              ? {
                  ...m,
                  status: "queued",
                  sub_status: null,
                  requested_language: newLanguage ?? m.requested_language,
                  transcript_text: null,
                  transliterated_text: null,
                  segments: [],
                }
              : m
          );
          setTranscriptView("original");
          setReTranscribeOpen(false);
          startPolling();
        }}
      />
    </div>
  );
}
