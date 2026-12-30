// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua
"use client";

import {
  createContext,
  useContext,
  useReducer,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import { usePostHog } from "posthog-js/react";
import { getMeeting } from "@/app/lib/api";
import { getUserStage, type UserStage } from "@/app/lib/stage-utils";

// â”€â”€ Types â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface QueueItem {
  id: string;
  meetingId: number;
  displayName: string;
  sourceType: "upload" | "youtube";
  stage: UserStage;
  status: "processing" | "done" | "failed" | "cancelled";
  errorMessage: string | null;
  addedAt: number;
}

interface QueueState {
  items: QueueItem[];
  isCollapsed: boolean;
  isVisible: boolean;
}

// â”€â”€ Actions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

type QueueAction =
  | { type: "ADD_ITEM"; payload: { meetingId: number; displayName: string; sourceType: "upload" | "youtube" } }
  | { type: "UPDATE_STAGE"; payload: { meetingId: number; stage: UserStage; status?: "processing" | "done" | "failed" | "cancelled"; errorMessage?: string | null } }
  | { type: "SET_COLLAPSED"; payload: { collapsed: boolean } }
  | { type: "SET_VISIBLE"; payload: { visible: boolean } }
  | { type: "CLEAR" };

function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case "ADD_ITEM": {
      const exists = state.items.some((i) => i.meetingId === action.payload.meetingId);
      if (exists) return state;
      const newItem: QueueItem = {
        id: crypto.randomUUID(),
        meetingId: action.payload.meetingId,
        displayName: action.payload.displayName,
        sourceType: action.payload.sourceType,
        stage: "uploaded",
        status: "processing",
        errorMessage: null,
        addedAt: Date.now(),
      };
      return { ...state, items: [...state.items, newItem], isVisible: true };
    }
    case "UPDATE_STAGE":
      return {
        ...state,
        items: state.items.map((item) =>
          item.meetingId === action.payload.meetingId
            ? {
                ...item,
                stage: action.payload.stage,
                status: action.payload.status ?? item.status,
                errorMessage: action.payload.errorMessage ?? item.errorMessage,
              }
            : item
        ),
      };
    case "SET_COLLAPSED":
      return { ...state, isCollapsed: action.payload.collapsed };
    case "SET_VISIBLE":
      return { ...state, isVisible: action.payload.visible };
    case "CLEAR":
      return { ...state, items: [], isVisible: false };
    default:
      return state;
  }
}

// â”€â”€ Context â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

interface ProcessingQueueContextValue {
  items: QueueItem[];
  isCollapsed: boolean;
  isVisible: boolean;
  addItem: (meetingId: number, displayName: string, sourceType: "upload" | "youtube") => void;
  setCollapsed: (collapsed: boolean) => void;
  clearQueue: () => void;
}

const ProcessingQueueContext = createContext<ProcessingQueueContextValue | null>(null);

export function useProcessingQueue() {
  const ctx = useContext(ProcessingQueueContext);
  if (!ctx) throw new Error("useProcessingQueue must be used within ProcessingQueueProvider");
  return ctx;
}

// â”€â”€ Provider â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const POLL_INTERVAL = 3000;
const AUTO_HIDE_DELAY = 10000;
const MAX_POLL_BACKOFF = 30000;

type PollEntry = {
  item: QueueItem | null;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  version: number;
  failures: number;
};

function createQueuePoller(onMeeting: (item: QueueItem, meeting: Awaited<ReturnType<typeof getMeeting>>) => boolean) {
  const entries = new Map<number, PollEntry>();

  function schedule(entry: PollEntry, delay: number) {
    entry.timer = setTimeout(async () => {
      entry.timer = null;
      const item = entry.item;
      if (!item) return;
      const version = entry.version;
      entry.inFlight = true;
      let delay = POLL_INTERVAL;
      try {
        const meeting = await getMeeting(item.meetingId);
        if (entry.item && entry.version === version) {
          entry.failures = 0;
          if (onMeeting(item, meeting)) entry.item = null;
        }
      } catch {
        if (entry.item && entry.version === version) {
          entry.failures++;
          delay = Math.min(MAX_POLL_BACKOFF, POLL_INTERVAL * 2 ** Math.min(entry.failures, 4));
        }
      } finally {
        entry.inFlight = false;
        if (entry.item) schedule(entry, delay);
        else entries.delete(item.meetingId);
      }
    }, delay);
  }

  function deactivate(entry: PollEntry) {
    entry.item = null;
    entry.version++;
    entry.failures = 0;
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = null;
  }

  return {
    sync(items: QueueItem[]) {
      const active = new Map(items.filter((item) => item.status === "processing").map((item) => [item.meetingId, item]));
      for (const [id, entry] of entries) {
        const item = active.get(id);
        if (!item) {
          deactivate(entry);
          if (!entry.inFlight) entries.delete(id);
        } else {
          entry.item = item;
          active.delete(id);
        }
      }
      for (const [id, item] of active) {
        const entry: PollEntry = { item, timer: null, inFlight: false, version: 0, failures: 0 };
        entries.set(id, entry);
        schedule(entry, POLL_INTERVAL);
      }
    },
    clear() {
      for (const [id, entry] of entries) {
        deactivate(entry);
        if (!entry.inFlight) entries.delete(id);
      }
    },
  };
}

export function ProcessingQueueProvider({ children }: { children: ReactNode }) {
  const posthog = usePostHog();
  const [state, dispatch] = useReducer(queueReducer, {
    items: [],
    isCollapsed: false,
    isVisible: false,
  });

  const autoHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const posthogRef = useRef(posthog);
  useEffect(() => { posthogRef.current = posthog; }, [posthog]);
  const pollerRef = useRef<ReturnType<typeof createQueuePoller> | null>(null);
  useEffect(() => {
    if (!pollerRef.current) pollerRef.current = createQueuePoller((item, meeting) => {
      const stage = getUserStage(meeting);
      const isFailed = stage === "failed";
      const isDone = stage === "done";
      const isCancelled = stage === "cancelled";
      dispatch({
        type: "UPDATE_STAGE",
        payload: {
          meetingId: item.meetingId,
          stage,
          status: isFailed ? "failed" : isDone ? "done" : isCancelled ? "cancelled" : "processing",
          errorMessage: isFailed ? (meeting.sub_status || "Processing failed") : null,
        },
      });
      if (isDone) {
        posthogRef.current?.capture("processing_queue_item_completed", {
          source_type: item.sourceType,
          duration_seconds: Math.round((Date.now() - item.addedAt) / 1000),
        });
        window.dispatchEvent(new Event("meeting-processing-complete"));
      }
      if (isFailed) {
        posthogRef.current?.capture("processing_queue_item_failed", {
          source_type: item.sourceType,
          error: meeting.sub_status || "Processing failed",
        });
      }
      return isFailed || isDone || isCancelled;
    });
    return () => { pollerRef.current?.clear(); };
  }, []);

  useEffect(() => {
    pollerRef.current?.sync(state.items);
  }, [state.items]);


  // Auto-hide 10s after all items reach terminal state
  useEffect(() => {
    if (state.items.length === 0) return;

    const allTerminal = state.items.every((i) => i.status !== "processing");

    if (allTerminal) {
      autoHideTimer.current = setTimeout(() => {
        dispatch({ type: "SET_VISIBLE", payload: { visible: false } });
      }, AUTO_HIDE_DELAY);
    } else if (autoHideTimer.current) {
      clearTimeout(autoHideTimer.current);
      autoHideTimer.current = null;
    }

    return () => {
      if (autoHideTimer.current) {
        clearTimeout(autoHideTimer.current);
        autoHideTimer.current = null;
      }
    };
  }, [state.items]);

  const addItem = useCallback(
    (meetingId: number, displayName: string, sourceType: "upload" | "youtube") => {
      if (autoHideTimer.current) {
        clearTimeout(autoHideTimer.current);
        autoHideTimer.current = null;
      }
      posthog?.capture("processing_queue_item_added", { source_type: sourceType });
      dispatch({ type: "ADD_ITEM", payload: { meetingId, displayName, sourceType } });
    },
    [posthog]
  );

  const setCollapsed = useCallback((collapsed: boolean) => {
    dispatch({ type: "SET_COLLAPSED", payload: { collapsed } });
  }, []);

  const clearQueue = useCallback(() => {
    pollerRef.current?.clear();
    dispatch({ type: "CLEAR" });
  }, []);

  return (
    <ProcessingQueueContext.Provider
      value={{
        items: state.items,
        isCollapsed: state.isCollapsed,
        isVisible: state.isVisible,
        addItem,
        setCollapsed,
        clearQueue,
      }}
    >
      {children}
    </ProcessingQueueContext.Provider>
  );
}
