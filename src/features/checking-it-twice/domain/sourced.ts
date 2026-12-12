/**
 * Reminders created by other features (appreciation/gifts, voice notes,
 * visit plans) or by hand. Idempotent on (source, kind, sourceId).
 */
import type { NewReminder } from "./engine";
import type { Reminder, ReminderSettings, SourcedReminderInput } from "./types";

export function sourcedDedupeKey(i: Pick<SourcedReminderInput, "source" | "kind" | "sourceId">): string {
  return `${i.source}:${i.kind}:${i.sourceId}`;
}

export type SourcedPlan =
  | { op: "insert"; reminder: NewReminder }
  | { op: "update"; id: string; patch: Partial<Reminder> }
  | { op: "noop"; id: string; reason: string };

export function planSourcedUpsert(input: SourcedReminderInput, existing: Reminder | undefined, settings: ReminderSettings): SourcedPlan {
  if (!input.title.trim()) throw new Error("title is required");
  if (input.contactId && input.officeId) {
    // Allowed: a person at a specific office. Nothing to validate here.
  }
  if (!existing) {
    return {
      op: "insert",
      reminder: {
        kind: input.kind,
        status: "open",
        title: input.title.trim(),
        notes: input.notes ?? null,
        contactId: input.contactId ?? null,
        officeId: input.officeId ?? null,
        dueOn: input.dueOn,
        dueTime: input.dueTime ?? null,
        leadDays: input.leadDays ?? settings.leadDays[input.kind],
        priority: input.priority ?? "normal",
        dedupeKey: sourcedDedupeKey(input),
        source: input.source,
        sourceId: input.sourceId,
        checkInRuleId: null,
        originalDueOn: null,
        completedAt: null,
        dismissedAt: null,
        dismissReason: null,
        customized: false,
      },
    };
  }
  if (existing.status !== "open") return { op: "noop", id: existing.id, reason: `already ${existing.status}` };
  if (existing.customized || existing.originalDueOn) {
    // The user has taken ownership of the wording/date; only refresh links.
    return { op: "update", id: existing.id, patch: { contactId: input.contactId ?? existing.contactId, officeId: input.officeId ?? existing.officeId } };
  }
  return {
    op: "update",
    id: existing.id,
    patch: {
      title: input.title.trim(),
      notes: input.notes ?? existing.notes,
      dueOn: input.dueOn,
      dueTime: input.dueTime ?? existing.dueTime,
      contactId: input.contactId ?? null,
      officeId: input.officeId ?? null,
    },
  };
}
