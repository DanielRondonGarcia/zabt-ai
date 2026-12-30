// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua
"use client";

import { useState } from "react";
import { MeetingType } from "@/app/lib/api";
import { Loader2, AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/app/components/ui/button";

type StructuredData = Record<string, unknown> | unknown[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getItems(data: StructuredData): unknown[] {
  if (Array.isArray(data)) return data;
  return Array.isArray(data.items) ? data.items : [];
}

interface StructuredOutputRendererProps {
  data: StructuredData | null;
  status: "pending" | "processing" | "completed" | "failed";
  layoutHint: "cards" | "table" | "columns" | "list";
  meetingType: MeetingType;
  onRetry?: () => void;
}

export function StructuredOutputRenderer({
  data,
  status,
  layoutHint,
  onRetry,
}: StructuredOutputRendererProps) {
  if (status === "processing" || status === "pending") {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <Loader2 className="size-6 animate-spin mb-3" />
        <p className="text-sm">Extracting structured output...</p>
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <AlertCircle className="size-6 mb-3 text-destructive" />
        <p className="text-sm mb-3">Extraction failed</p>
        {onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry} className="gap-2">
            <RefreshCw className="size-3" />
            Retry
          </Button>
        )}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <p className="text-sm">No structured output available</p>
      </div>
    );
  }

  switch (layoutHint) {
    case "cards":
      return <CardGrid data={data} />;
    case "table":
      return <DataTable data={data} />;
    case "columns":
      return <ColumnLayout data={data} />;
    case "list":
    default:
      return <ItemList data={data} />;
  }
}

// ── Layout: Cards (grooming → user stories) ─────────────────────────────────

const PAGE_SIZE = 50;

function ProgressiveItems<T>({ items, children }: {
  items: T[];
  children: (visible: T[]) => React.ReactNode;
}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  return (
    <>
      {children(items.slice(0, limit))}
      {limit < items.length && (
        <button type="button" className="text-sm text-primary underline" onClick={() => setLimit((current) => current + PAGE_SIZE)}>
          Show more ({Math.min(limit, items.length)} of {items.length} shown)
        </button>
      )}
    </>
  );
}

function CardGrid({ data }: { data: StructuredData }) {
  const items = getItems(data);
  const sprint = !Array.isArray(data) ? data.sprint_name : null;

  return (
    <div className="space-y-3">
      {Boolean(sprint) && (typeof sprint === "object" ? (
        <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{renderValue(sprint)}</div>
      ) : (
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{renderValue(sprint)}</p>
      ))}
      <ProgressiveItems items={items}>{(visible) => visible.map((entry, i) => {
        if (!isRecord(entry)) {
          return <div key={i} className="border border-border rounded-lg p-4">{renderValue(entry)}</div>;
        }
        const title = entry.title || entry.user_story || entry.name || entry.story || "";
        const id = entry.id || entry.story_id;
        const estimate = entry.estimate || entry.story_points || entry.points;
        const description = entry.description || entry.details;
        const criteria = entry.acceptance_criteria || entry.criteria;
        const status = entry.status;

        return (
          <div key={i} className="border border-border rounded-lg p-4 space-y-2">
            <div className="flex justify-between items-start">
              {Boolean(id) && (typeof id === "object" ? (
                <div className="text-xs font-semibold text-primary">{renderValue(id)}</div>
              ) : (
                <span className="text-xs font-semibold text-primary">{typeof id === "number" ? `US-${String(id).padStart(3, "0")}` : renderValue(id)}</span>
              ))}
              {Boolean(estimate) && (typeof estimate === "object" ? (
                <div className="text-xs font-medium bg-secondary px-2 py-0.5 rounded-full">{renderValue(estimate)}</div>
              ) : (
                <span className="text-xs font-medium bg-secondary px-2 py-0.5 rounded-full">
                  {typeof estimate === "number" ? `${estimate} pts` : renderValue(estimate)}
                </span>
              ))}
            </div>
            {typeof title === "object" && title !== null ? (
              <div className="text-sm font-medium text-foreground">{renderValue(title)}</div>
            ) : (
              <p className="text-sm font-medium text-foreground">{renderValue(title)}</p>
            )}
            {Boolean(description) && (typeof description === "object" ? (
              <div className="text-xs text-muted-foreground">{renderValue(description)}</div>
            ) : (
              <p className="text-xs text-muted-foreground">{renderValue(description)}</p>
            ))}
            {Array.isArray(criteria) && criteria.length > 0 && (
              <ProgressiveItems items={criteria}>{(shown: unknown[]) => (
                <ul className="text-xs text-muted-foreground pl-4 space-y-0.5">
                  {shown.map((criterion, j) => <li key={j} className="list-disc">{renderValue(criterion)}</li>)}
                </ul>
              )}</ProgressiveItems>
            )}
            {!Array.isArray(criteria) && Boolean(criteria) && renderValue(criteria)}
            {Boolean(status) && (typeof status === "object" ? (
              <div className="text-[10px] font-medium bg-accent px-2 py-0.5 rounded-full">{renderValue(status)}</div>
            ) : (
              <span className="text-[10px] font-medium bg-accent px-2 py-0.5 rounded-full">{renderValue(status)}</span>
            ))}
          </div>
        );
      })}</ProgressiveItems>
    </div>
  );
}

// ── Layout: Table (standup → speaker rows) ──────────────────────────────────

function DataTable({ data }: { data: StructuredData }) {
  const items = getItems(data);
  if (items.length === 0) return <p className="text-sm text-muted-foreground">No data</p>;

  const allKeys = new Set<string>();
  items.forEach((item) => {
    if (isRecord(item)) Object.keys(item).forEach((key) => allKeys.add(key));
  });
  const columns = [...allKeys].filter((key) => key !== "meeting_type");

  return (
    <div className="overflow-x-auto">
      <ProgressiveItems items={items}>{(visible) => (
        <ProgressiveItems items={columns}>{(visibleColumns) => (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                {visibleColumns.map((col) => (
                  <th key={col} className="text-left py-2 px-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                    {col.replace(/_/g, " ")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((item, i) => (
                <tr key={i} className="border-b border-border last:border-b-0">
                  {visibleColumns.map((col) => (
                    <td key={col} className="py-2.5 px-3 text-foreground align-top">
                      {renderValue(isRecord(item) ? item[col] : undefined)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}</ProgressiveItems>
      )}</ProgressiveItems>
    </div>
  );
}

// ── Layout: Columns (retro → went well / improve / actions) ─────────────────

function ColumnLayout({ data }: { data: StructuredData }) {
  if (Array.isArray(data)) return <ItemList data={data} />;
  // Filter out non-array fields and meeting_type
  const columnKeys = Object.keys(data).filter(
    (k) => k !== "meeting_type" && Array.isArray(data[k])
  );

  return (
    <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(${Math.min(columnKeys.length, 3)}, 1fr)` }}>
      <ProgressiveItems items={columnKeys}>{(visibleKeys) => visibleKeys.map((key) => (
        <div key={key} className="space-y-2">
          <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
            {key.replace(/_/g, " ")}
          </h4>
          <div className="space-y-1.5">
            <ProgressiveItems items={Array.isArray(data[key]) ? data[key] : []}>{(visible: unknown[]) => visible.map((item, i) => (
              <div key={i} className="text-sm text-foreground bg-secondary/50 rounded-md px-3 py-2">
                {renderValue(item)}
              </div>
            ))}</ProgressiveItems>
          </div>
        </div>
      ))}</ProgressiveItems>
    </div>
  );
}

// ── Layout: List (generic / 1:1 → simple list) ─────────────────────────────

function ItemList({ data }: { data: StructuredData }) {
  // Handle bare array (old format)
  if (Array.isArray(data)) {
    return (
      <div className="space-y-3">
        <ProgressiveItems items={data}>{(visible) => visible.map((item, i: number) => (
          <div key={i} className="text-sm text-foreground bg-secondary/50 rounded-md px-3 py-2">
            {renderValue(item)}
          </div>
        ))}</ProgressiveItems>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <ProgressiveItems items={Object.entries(data)}>{(visible) => visible.map(([key, value]) => {
        if (key === "meeting_type") return null;
        return (
          <div key={key} className="space-y-1.5">
            <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
              {key.replace(/_/g, " ")}
            </h4>
            <div className="text-sm text-foreground">{renderValue(value)}</div>
          </div>
        );
      })}</ProgressiveItems>
    </div>
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function renderValue(value: unknown): React.ReactNode {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return (
      <ProgressiveItems items={value}>{(visible) => typeof value[0] === "string" ? (
        <ul className="list-disc pl-4 space-y-0.5">
          {visible.map((item, i) => <li key={i}>{renderValue(item)}</li>)}
        </ul>
      ) : (
        <div className="space-y-1">
          {visible.map((item, i) => <div key={i} className="text-xs">{renderValue(item)}</div>)}
        </div>
      )}</ProgressiveItems>
    );
  }
  if (isRecord(value)) return renderObjectFields(value);
  return String(value);
}

function renderObjectFields(obj: Record<string, unknown>): React.ReactNode {
  return (
    <div className="space-y-0.5">
      <ProgressiveItems items={Object.entries(obj)}>{(visible) => visible.map(([k, v]) => {
        if (v === null || v === undefined) return null;
        return (
          <div key={k}>
            <span className="text-muted-foreground font-medium">{k.replace(/_/g, " ")}: </span>
            {Array.isArray(v) && v.length <= PAGE_SIZE && v.every((item) => item === null || typeof item !== "object")
              ? v.join(", ")
              : typeof v !== "object" ? String(v) : renderValue(v)}
          </div>
        );
      })}</ProgressiveItems>
    </div>
  );
}
