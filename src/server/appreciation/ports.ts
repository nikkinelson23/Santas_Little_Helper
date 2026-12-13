/**
 * Boundaries to other features. Each has a "not connected" default so the appreciation
 * feature works on its own and never pretends an integration exists.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Recipient } from "@/lib/appreciation/types";

export type Subject = { personId: string } | { organizationId: string };

export interface Preference {
  id: string;
  category: string; // e.g. "coffee", "food", "flowers", "hobby"
  value: string; // e.g. "oat milk latte"
  sentiment: "likes" | "dislikes" | "avoid" | "neutral";
  note?: string | null;
}

export interface Occasion {
  id: string;
  label: string; // "Birthday", "Work anniversary", "Wedding anniversary"
  date: string; // next occurrence, YYYY-MM-DD
  personId?: string | null;
  organizationId?: string | null;
}

/** Provided by the contact & office profiles feature. */
export interface Directory {
  readonly connected: boolean;
  names(recipients: Recipient[]): Promise<Map<string, string>>;
  preferences(subject: Subject): Promise<Preference[]>;
  upcomingOccasions(subject: Subject, from: string, days: number): Promise<Occasion[]>;
  /** For an office: the contacts who work there (used to pull their preferences into office ideas). */
  organizationMembers?(organizationId: string): Promise<{ personId: string; name: string }[]>;
}

export const notConnectedDirectory: Directory = {
  connected: false,
  names: async () => new Map(),
  preferences: async () => [],
  upcomingOccasions: async () => [],
};

/**
 * Provided by the reminders feature (Checking It Twice): remindersFor(supabase) from
 * '@/features/checking-it-twice/server'. Idempotent on (source, sourceId, kind) and never
 * resurrects a reminder the user completed or dismissed.
 */
export interface ReminderSink {
  readonly connected: boolean;
  upsertSourcedReminder(
    accountId: string,
    r: {
      kind: "thank_you" | "planned_gift";
      title: string;
      dueOn: string;
      dueTime?: string;
      contactId?: string;
      officeId?: string;
      source: "appreciation";
      sourceId: string;
      notes?: string;
    },
  ): Promise<void>;
  resolveSourcedReminder(accountId: string, r: { source: "appreciation"; sourceId: string; kind: "thank_you" | "planned_gift" }): Promise<void>;
}

export const notConnectedReminders: ReminderSink = {
  connected: false,
  upsertSourcedReminder: async () => {},
  resolveSourcedReminder: async () => {},
};

/** Private photo storage: Supabase bucket "photos", keys under {account_id}/gifts/, signed URLs only. */
export interface PhotoStorage {
  readonly connected: boolean;
  signedUrl(path: string, expiresInSeconds: number): Promise<string | null>;
  remove(path: string): Promise<void>;
}

export const notConnectedStorage: PhotoStorage = {
  connected: false,
  signedUrl: async () => null,
  remove: async () => {},
};

export function supabasePhotoStorage(sb: SupabaseClient): PhotoStorage {
  return {
    connected: true,
    async signedUrl(path, expiresIn) {
      const { data } = await sb.storage.from("photos").createSignedUrl(path, expiresIn);
      return data?.signedUrl ?? null;
    },
    async remove(path) {
      await sb.storage.from("photos").remove([path]);
    },
  };
}

export class IntegrationNotConnectedError extends Error {
  constructor(public readonly integration: string) {
    super(`${integration} isn't connected yet`);
  }
}
