// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua

import { isAxiosError } from "axios";
import { AlertCircle } from "lucide-react";

export type AIChatFailure = {
  message: string;
  tone: "error" | "warning";
};

export function describeAIChatFailure(error: unknown): AIChatFailure {
  const response = isAxiosError<{ code?: string }>(error) ? error.response : undefined;
  if (response?.status === 503 && response.data?.code === "weekly_usage_limit_exhausted") {
    return { message: "The AI provider's weekly usage limit has been reached.", tone: "warning" };
  }
  return {
    message: response?.status === 503
      ? "Zabt is temporarily unavailable. Please wait a moment and try again."
      : "Zabt could not answer that question right now. Please try again.",
    tone: "error",
  };
}

export function AIChatFailureNotice({ failure }: { failure: AIChatFailure }) {
  const warning = failure.tone === "warning";
  const panelColor = warning
    ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
    : "border-primary/25 bg-primary/10 text-stone-700";
  const iconColor = warning ? "text-amber-700 dark:text-amber-300" : "text-primary";

  return (
    <div role="alert" className={`rounded-lg border p-3 text-sm ${panelColor}`}>
      <div className="flex items-start gap-2">
        <AlertCircle aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${iconColor}`} />
        <p>{failure.message}</p>
      </div>
    </div>
  );
}
