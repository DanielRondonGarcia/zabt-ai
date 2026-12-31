// SPDX-License-Identifier: AGPL-3.0-only
export function meetingChatPayload(
  meetingId: number,
  message: string,
  conversationId?: number,
) {
  return {
    meeting_id: meetingId,
    message,
    ...(conversationId !== undefined
      ? { conversation_id: conversationId }
      : {}),
  };
}

export function sourceSeekSeconds(
  source: { meeting_id: number; kind: string; start_seconds?: number | null },
  meetingId: number,
): number | null {
  const seconds = source.start_seconds;
  return source.meeting_id === meetingId &&
    source.kind === "transcript" &&
    typeof seconds === "number" &&
    Number.isFinite(seconds) &&
    seconds >= 0
    ? seconds
    : null;
}

export function createRequestGate() {
  let generation = 0;
  return {
    start: () => ++generation,
    isCurrent: (token: number) => token === generation,
    invalidate: () => {
      generation++;
    },
  };
}
