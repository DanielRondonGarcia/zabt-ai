// SPDX-License-Identifier: AGPL-3.0-only
import type { Root, Element, ElementContent } from "hast";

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

// Transform Markdown text nodes only; never reinterpret code or existing links.
export function citationPlugin(
  sources: { meeting_id: number; kind: string; chunk_index: number }[],
  meetingId: number,
) {
  const pattern = /\[meeting:(\d+)\s+kind:([\w-]+)\s+chunk:(\d+)\]/gi;
  function visit(parent: Root | Element) {
    const children: ElementContent[] = [];
    for (const child of parent.children) {
      if (child.type === "element" && !["code", "pre", "a"].includes(child.tagName)) {
        visit(child);
      }
      if (child.type !== "text") {
        if (child.type !== "doctype") children.push(child);
        continue;
      }
      let offset = 0;
      for (const match of child.value.matchAll(pattern)) {
        const [token, id, kind, chunk] = match;
        const index = sources.findIndex(source =>
          source.meeting_id === meetingId && Number(id) === meetingId &&
          source.kind === kind && source.chunk_index === Number(chunk)
        );
        const before = child.value.slice(offset, match.index);
        if (before) children.push({ type: "text", value: before });
        if (index >= 0) {
          children.push({
            type: "element", tagName: "span",
            properties: { dataCitation: index }, children: [],
          });
        }
        offset = match.index + token.length;
      }
      if (offset < child.value.length) {
        children.push({ type: "text", value: child.value.slice(offset) });
      }
    }
    parent.children = children;
  }
  return () => (tree: Root) => visit(tree);
}

export function sourcePreview(text: string) {
  return text.replace(/\[source=[^\]]+\]/gi, "")
    .replace(/(?:^|\s)#{1,6}\s+|\*\*/g, " ")
    .replace(/\s+/g, " ").trim();
}
