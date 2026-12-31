// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useState } from "react";
import { Button } from "@/app/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/app/components/ui/dialog";
import {
  listMeetingMembers,
  removeMeetingMember,
  saveMeetingMember,
  type MeetingAccessRole,
  type MeetingMember,
} from "@/app/lib/api";

export function MeetingAccessDialog({
  meetingId,
  open,
  onOpenChange,
}: {
  meetingId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [members, setMembers] = useState<MeetingMember[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MeetingAccessRole>("viewer");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    listMeetingMembers(meetingId)
      .then((items) => {
        if (active) setMembers(items);
      })
      .catch(() => {
        if (active) setError("Could not load access. Please try again.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [meetingId, open]);

  async function save(address: string, nextRole: MeetingAccessRole) {
    setBusy(true);
    setError(null);
    try {
      const member = await saveMeetingMember(
        meetingId,
        address.trim(),
        nextRole,
      );
      setMembers((current) => [
        ...current.filter((item) => item.user_id !== member.user_id),
        member,
      ]);
      setEmail("");
    } catch {
      setError(
        "Could not update access. Check that the email belongs to a registered account and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function remove(member: MeetingMember) {
    setBusy(true);
    setError(null);
    try {
      await removeMeetingMember(meetingId, member.user_id);
      setMembers((current) =>
        current.filter((item) => item.user_id !== member.user_id),
      );
    } catch {
      setError("Could not remove access. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Manage meeting access</DialogTitle>
          <DialogDescription>
            Viewers can read this meeting and use private AI Chat. Editors can
            also edit the summary. Removing direct access does not remove group
            access. No email is sent.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim()) void save(email, role);
          }}
        >
          <label className="block text-sm font-medium" htmlFor="access-email">
            Account email
          </label>
          <input
            id="access-email"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          />
          <div className="flex gap-2">
            <label className="sr-only" htmlFor="access-role">
              Access role
            </label>
            <select
              id="access-role"
              value={role}
              onChange={(event) =>
                setRole(event.target.value as MeetingAccessRole)
              }
              className="rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </select>
            <Button type="submit" disabled={busy || loading}>
              Add or update
            </Button>
          </div>
        </form>
        <div className="space-y-2" aria-live="polite">
          {loading ? (
            <p>Loading access...</p>
          ) : members.length === 0 ? (
            <p className="text-muted-foreground">
              No direct access granted yet.
            </p>
          ) : (
            members.map((member) => (
              <div
                key={member.user_id}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2"
              >
                <span className="min-w-0 flex-1 break-all">{member.email}</span>
                <label
                  className="sr-only"
                  htmlFor={`member-role-${member.user_id}`}
                >
                  Role for {member.email}
                </label>
                <select
                  id={`member-role-${member.user_id}`}
                  value={member.role}
                  disabled={busy}
                  onChange={(event) =>
                    void save(
                      member.email,
                      event.target.value as MeetingAccessRole,
                    )
                  }
                  className="rounded-md border bg-background p-1"
                >
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                </select>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void remove(member)}
                  aria-label={`Remove access for ${member.email}`}
                >
                  Remove
                </Button>
              </div>
            ))
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
