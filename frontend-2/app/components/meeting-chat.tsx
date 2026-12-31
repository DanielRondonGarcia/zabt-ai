// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useCallback, useEffect, useRef, memo, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/app/components/ui/button";
import {
  askMeetingChat,
  deleteAiChatConversation,
  getMeetingChat,
  listMeetingChats,
  type AIChatSource,
  type MeetingChatSummary,
} from "@/app/lib/api";
import {
  citationPlugin,
  sourcePreview,
  createRequestGate,
  meetingChatPayload,
  sourceSeekSeconds,
} from "@/app/lib/meeting-collaboration";

type Message = {
  role: "user" | "assistant";
  content: string;
  sources: AIChatSource[];
};

type ChatProps = {
  meetingId: number;
  onSeek: (seconds: number) => void;
  canSeek: boolean;
};

const Answer = memo(function Answer({
  message, meetingId, canSeek, onSeek,
}: ChatProps & { message: Message }) {
  const details = useRef<HTMLDetailsElement>(null);
  const sources = message.sources.filter(source => source.meeting_id === meetingId);

  function citation(index: number) {
    const source = sources[index];
    if (!source) return null;
    const seconds = canSeek ? sourceSeekSeconds(source, meetingId) : null;
    const time = seconds === null ? null :
      Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
    return (
      <button
        type="button"
        className="not-prose inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 align-middle text-xs font-medium text-primary hover:bg-primary/20 hover:underline focus-visible:ring-2"
        aria-label={time ? "Play at " + time : "View source " + (index + 1)}
        onClick={() => {
          if (seconds !== null) return onSeek(seconds);
          if (!details.current) return;
          details.current.open = true;
          const row = details.current.querySelectorAll("li")[index];
          row?.focus({ preventScroll: true });
          row?.scrollIntoView({ block: "nearest" });
        }}
      >
        {index + 1} · {time ? "Play at " + time : source.kind}
      </button>
    );
  }

  return (
    <>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[citationPlugin(sources, meetingId)]}
        components={{
          span: ({ node, children }) => {
            const index = node?.properties.dataCitation;
            return typeof index === "number" ? citation(index) : <span>{children}</span>;
          },
        }}
      >
        {message.content}
      </ReactMarkdown>
      {sources.length > 0 && (
        <details ref={details} className="not-prose mt-4 border-t pt-3 text-sm">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            Sources ({sources.length})
          </summary>
          <ol className="mt-2 space-y-2">
            {sources.map((source, index) => (
              <li key={index} tabIndex={-1} className="rounded-lg bg-muted/40 p-3 focus:ring-2 focus:ring-primary">
                {canSeek && sourceSeekSeconds(source, meetingId) !== null
                  ? citation(index)
                  : <span className="text-xs font-semibold capitalize">{index + 1} · {source.kind}</span>}
                <p className="mt-1 leading-relaxed text-muted-foreground">{sourcePreview(source.text)}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
});

export function MeetingChat({ meetingId, onSeek, canSeek }: ChatProps) {
  const [conversations, setConversations] = useState<MeetingChatSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [loadingList, setLoadingList] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listGate] = useState(createRequestGate);
  const [threadGate] = useState(createRequestGate);
  const [actionGate] = useState(createRequestGate);
  const loadList = useCallback(
    async (showLoading = true) => {
      const token = listGate.start();
      if (showLoading) setLoadingList(true);
      try {
        const items = await listMeetingChats(meetingId);
        if (listGate.isCurrent(token)) setConversations(items);
      } catch {
        if (listGate.isCurrent(token))
          setError("Could not load conversations. Please try again.");
      } finally {
        if (listGate.isCurrent(token)) setLoadingList(false);
      }
    },
    [listGate, meetingId],
  );
  useEffect(() => {
    const token = listGate.start();
    listMeetingChats(meetingId)
      .then((items) => {
        if (listGate.isCurrent(token)) setConversations(items);
      })
      .catch(() => {
        if (listGate.isCurrent(token))
          setError("Could not load conversations. Please try again.");
      })
      .finally(() => {
        if (listGate.isCurrent(token)) setLoadingList(false);
      });
    return () => {
      listGate.invalidate();
      threadGate.invalidate();
      actionGate.invalidate();
    };
  }, [meetingId, listGate, threadGate, actionGate]);
  function newChat() {
    threadGate.invalidate();
    setActiveId(null);
    setMessages([]);
    setLoadingThread(false);
    setError(null);
  }
  async function selectChat(id: number) {
    const token = threadGate.start();
    setActiveId(id);
    setMessages([]);
    setLoadingThread(true);
    setError(null);
    try {
      const detail = await getMeetingChat(id);
      if (!threadGate.isCurrent(token)) return;
      if (detail.meeting_id !== meetingId)
        throw new Error("Conversation scope mismatch");
      setMessages(
        detail.messages.map(({ role, content, sources }) => ({
          role,
          content,
          sources: sources ?? [],
        })),
      );
    } catch {
      if (threadGate.isCurrent(token))
        setError("Could not load this conversation. Please try again.");
    } finally {
      if (threadGate.isCurrent(token)) setLoadingThread(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text || asking || loadingThread || deleting) return;
    const token = actionGate.start();
    setAsking(true);
    setError(null);
    setMessages((current) => [
      ...current,
      { role: "user", content: text, sources: [] },
    ]);
    setQuestion("");
    try {
      const response = await askMeetingChat(
        meetingChatPayload(meetingId, text, activeId ?? undefined),
      );
      if (!actionGate.isCurrent(token)) return;
      if (response.meeting_id !== meetingId)
        throw new Error("Conversation scope mismatch");
      setActiveId(response.conversation_id);
      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          content: response.answer,
          sources: response.sources ?? [],
        },
      ]);
      void loadList();
    } catch {
      if (actionGate.isCurrent(token)) {
        setError("Could not get an answer. Please try again.");
        setQuestion(text);
        setMessages((current) => current.slice(0, -1));
      }
    } finally {
      if (actionGate.isCurrent(token)) setAsking(false);
    }
  }
  async function remove(id: number) {
    if (
      !window.confirm(
        "Delete this private conversation? This cannot be undone.",
      )
    )
      return;
    const token = actionGate.start();
    listGate.invalidate();
    setDeleting(true);
    setError(null);
    try {
      await deleteAiChatConversation(id);
      if (!actionGate.isCurrent(token)) return;
      setConversations((current) => current.filter((item) => item.id !== id));
      void loadList();
      if (id === activeId) newChat();
    } catch {
      if (actionGate.isCurrent(token)) {
        setError("Could not delete this conversation. Please try again.");
        void loadList();
      }
    } finally {
      if (actionGate.isCurrent(token)) setDeleting(false);
    }
  }
  const busy = asking || deleting;
  return (
    <section
      aria-label="Meeting AI chat"
      className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]"
    >
      <aside className="space-y-3 rounded-lg border bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Your conversations</h2>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={newChat}
          >
            New chat
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Your chat history is private to you.
        </p>
        {loadingList ? (
          <p role="status" className="text-sm">
            Loading conversations...
          </p>
        ) : conversations.length === 0 ? (
          <p className="text-sm text-muted-foreground">No conversations yet.</p>
        ) : (
          <ul className="space-y-2">
            {conversations.map((item) => (
              <li key={item.id} className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  aria-current={activeId === item.id ? "true" : undefined}
                  onClick={() => void selectChat(item.id)}
                  className="min-w-0 flex-1 truncate rounded-md p-2 text-left text-sm hover:bg-muted aria-[current=true]:bg-muted"
                >
                  {item.title}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove(item.id)}
                  aria-label={`Delete conversation ${item.title}`}
                  className="rounded-md p-2 text-xs text-muted-foreground hover:text-destructive"
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void loadList()}
          disabled={loadingList}
        >
          Refresh
        </Button>
      </aside>
      <div className="space-y-4 rounded-lg border bg-card p-4">
        <h2 className="font-semibold">Ask about this meeting</h2>
        <div aria-live="polite" className="space-y-4">
          {loadingThread && <p role="status">Loading conversation...</p>}
          {!loadingThread && messages.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Ask a question to start a new conversation.
            </p>
          )}
          {messages.map((item, index) => (
            <article key={index} className="rounded-lg border p-3">
              <p className="mb-2 text-xs font-semibold text-muted-foreground">
                {item.role === "user" ? "You" : "Zabt"}
              </p>
              <div className="prose prose-sm max-w-none [overflow-wrap:anywhere] [&_h1]:text-lg [&_h2]:text-base">
                {item.role === "assistant" ? (
                  <Answer message={item} meetingId={meetingId} canSeek={canSeek} onSeek={onSeek} />
                ) : (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.content}</ReactMarkdown>
                )}
              </div>
            </article>
          ))}
          {asking && <p role="status">Thinking...</p>}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <form onSubmit={submit} className="flex flex-col gap-2">
          <label
            htmlFor="meeting-chat-question"
            className="text-sm font-medium"
          >
            Your question
          </label>
          <textarea
            id="meeting-chat-question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            rows={3}
            className="w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
          />
          <Button
            type="submit"
            className="self-end"
            disabled={busy || loadingThread || !question.trim()}
          >
            Ask
          </Button>
        </form>
      </div>
    </section>
  );
}
