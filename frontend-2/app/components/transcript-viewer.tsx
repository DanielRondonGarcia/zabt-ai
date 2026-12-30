// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua
"use client";

import { memo, useEffect, useMemo, useRef } from "react";
import type { TranscriptSegment, TranscriptWord } from "@/app/lib/api";
import { useTranscriptStore } from "@/app/lib/use-transcript-store";
import { UserRound } from "lucide-react";

const formatTime = (seconds: number) => {
    if (isNaN(seconds) || seconds < 0) return "0:00";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
};

const SPEAKER_COLORS: Record<string, string> = {
    SPEAKER_00: "bg-stone-500 text-white",
    SPEAKER_01: "bg-stone-600 text-white",
    SPEAKER_02: "bg-stone-700 text-white",
    SPEAKER_03: "bg-stone-400 text-stone-950",
};

const getSpeakerColor = (speaker: string) =>
    SPEAKER_COLORS[speaker] ?? "bg-stone-200 text-stone-500";

const getSpeakerLabel = (speaker: string) => {
    if (speaker === "SPEAKER_UNKNOWN") return "Unidentified speaker";
    const num = speaker.split("_")[1];
    return num !== undefined ? `Speaker ${parseInt(num) + 1}` : speaker;
};

function estimateWords(segment: TranscriptSegment): TranscriptWord[] {
    const tokens = segment.text.match(/\S+/g) ?? [];
    if (!tokens.length || !(segment.end > segment.start)) return [];
    const step = (segment.end - segment.start) / tokens.length;
    return tokens.map((word, index) => ({
        word,
        start: segment.start + index * step,
        end: segment.start + (index + 1) * step,
    }));
}

const SegmentRow = memo(function SegmentRow({
    segment,
    isPaywalled,
}: {
    segment: TranscriptSegment;
    isPaywalled: boolean;
}) {
    const row = useRef<HTMLElement>(null);
    const setSeekRequest = useTranscriptStore((state) => state.setSeekRequest);
    const estimated = !Array.isArray(segment.words) || !segment.words.length;
    const words = useMemo(() => estimated ? estimateWords(segment) : segment.words, [estimated, segment]);
    const isUnknown = segment.speaker === "SPEAKER_UNKNOWN";
    const speakerLabel = getSpeakerLabel(segment.speaker);
    // Subscribe once per row, not once per word or to every animation frame.
    const activeWord = useTranscriptStore(({ currentTime }) => {
        if (currentTime < segment.start || currentTime >= segment.end) return null;
        return words.findIndex(word => currentTime >= word.start && currentTime < word.end);
    });
    const isActive = activeWord !== null;

    useEffect(() => {
        const article = row.current;
        if (!article || !isActive || isPaywalled) return;
        const panel = article.closest<HTMLElement>("[data-transcript-scroll]");
        if (!panel || panel.scrollHeight <= panel.clientHeight) return;
        const target = article.querySelector('[aria-current="time"]') ?? article;
        const bounds = target.getBoundingClientRect();
        const viewport = panel.getBoundingClientRect();
        // Avoid scrolling back to the start of a tall paragraph between words.
        if (target === article && bounds.bottom > viewport.top && bounds.top < viewport.bottom) return;
        const margin = panel.clientHeight * 0.15;
        if (bounds.top >= viewport.top + margin && bounds.bottom <= viewport.bottom - margin) return;
        const center = bounds.top + Math.min(bounds.height, panel.clientHeight) / 2;
        panel.scrollTo({ top: panel.scrollTop + center - viewport.top - panel.clientHeight / 2 });
    }, [activeWord, isActive, isPaywalled]);

    return (
        <article
            ref={row}
            aria-current={isActive ? "true" : undefined}
            data-active={isActive ? "true" : "false"}
            className={`flex gap-3 border-b border-border py-4 last:border-none ${
                isActive ? "rounded-lg border-l-2 border-l-primary bg-primary/5 pl-3" : ""
            } ${
                isPaywalled ? "pointer-events-none select-none opacity-50 blur-sm" : ""
            }`}
        >
            {/* Avatar */}
            <div className="flex-shrink-0 pt-0.5">
                <div
                    className={`flex size-8 items-center justify-center rounded-full text-sm font-semibold ${getSpeakerColor(segment.speaker)}`}
                >
                    {isUnknown ? (
                        <UserRound className="size-3.5" aria-hidden="true" />
                    ) : (
                        speakerLabel.charAt(speakerLabel.indexOf(" ") + 1)
                    )}
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 min-w-0">
                <div className="flex items-baseline gap-2 mb-1">
                    <span className="text-sm font-medium text-foreground">
                        {speakerLabel}
                    </span>
                    <button
                        type="button"
                        aria-label={`Seek to ${formatTime(segment.start)}`}
                        className="touch-manipulation cursor-pointer text-xs tabular-nums text-muted-foreground transition-colors motion-reduce:transition-none hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                        onClick={() => setSeekRequest(segment.start)}
                    >
                        {formatTime(segment.start)}
                    </button>
                </div>
                <p className="text-sm leading-relaxed text-foreground">
                    {words.length > 0 ? (
                        words.map((word, index) => {
                            const label = `${estimated ? "Approximate seek" : "Seek"} to ${formatTime(word.start)}`;
                            return (
                                <button
                                    key={index}
                                    type="button"
                                    disabled={isPaywalled}
                                    aria-current={activeWord === index ? "time" : undefined}
                                    aria-label={`${word.word} — ${label}`}
                                    title={label}
                                    onClick={() => setSeekRequest(word.start)}
                                    className={`mr-0.5 inline cursor-pointer rounded px-0.5 text-left transition-colors duration-75 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                                        activeWord === index ? "bg-primary text-primary-foreground" : "hover:bg-accent hover:underline"
                                    }`}
                                >
                                    {word.word}
                                </button>
                            );
                        })
                    ) : (
                        segment.text
                    )}
                </p>
            </div>
        </article>
    );
});

export function TranscriptViewer({
    segments,
    transcriptText,
    isFreeTier = false,
}: {
    segments: TranscriptSegment[];
    transcriptText?: string | null;
    isFreeTier?: boolean;
}) {
    if (!segments || segments.length === 0) {
        if (transcriptText?.trim()) {
            return (
                <article className="space-y-3 py-4">
                    <div className="rounded-lg border border-border bg-muted/50 px-3.5 py-2.5">
                        <p className="text-xs leading-relaxed text-muted-foreground">
                            Text transcript without timestamped segments. Seeking is unavailable.
                        </p>
                    </div>
                    <p className="break-words whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                        {transcriptText}
                    </p>
                </article>
            );
        }
        return <p className="py-4 text-sm text-muted-foreground">No transcript available.</p>;
    }

    return (
        <div className="min-w-0">
            {[...segments].sort((a, b) => a.start - b.start).map((segment, index) => (
                <SegmentRow
                    key={index}
                    segment={segment}
                    isPaywalled={isFreeTier && segment.start >= 1800}
                />
            ))}
        </div>
    );
}
