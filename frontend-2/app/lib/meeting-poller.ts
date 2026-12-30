// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua

type Options<T> = {
  request: () => Promise<T>;
  onMeeting: (value: T) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
};

function isTransient(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("response" in error)) return true;
  const response = error.response;
  if (typeof response !== "object" || response === null || !("status" in response)) return true;
  const status = response.status;
  return typeof status === "number" && (status === 408 || status === 429 || status >= 500);
}

export function createMeetingPoller<T>(options: Options<T>) {
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = false,
    inFlight = false,
    generation = 0,
    failures = 0,
    started = 0;
  const schedule = (delay: number) => {
    timer = setTimer(async () => {
      timer = null;
      if (!active) return;
      const current = generation;
      inFlight = true;
      let delay = 3000;
      try {
        const result = await options.request();
        if (active && current === generation) {
          failures = 0;
          if (!options.onMeeting(result)) active = false;
          delay = now() - started >= 30000 ? 10000 : 3000;
        }
      } catch (error) {
        if (active && current === generation) {
          failures++;
          if (!isTransient(error) || failures > 3) active = false;
          else delay = Math.min(30000, 3000 * 2 ** failures);
        }
      } finally {
        inFlight = false;
        if (active) schedule(delay);
      }
    }, delay);
  };
  return {
    start() {
      if (active) return;
      active = true;
      generation++;
      failures = 0;
      started = now();
      if (!inFlight) schedule(3000);
    },
    stop() {
      active = false;
      generation++;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
