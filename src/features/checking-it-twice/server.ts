/**
 * Server-side entry point for other features:
 *   import { remindersFor } from '@/features/checking-it-twice/server'
 *   await remindersFor(c.var.supabase).upsertSourcedReminder(c.var.accountId, {...})
 * With the user's client, RLS scopes everything to that user. The cron job
 * passes the admin client plus the userId it is acting for.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BriefingLlm } from "./domain/briefing";
import { SupabaseRepository } from "./repo/supabase";
import { CheckingItTwice } from "./service";

export function remindersFor(supabase: SupabaseClient, opts: { userId?: string; llm?: BriefingLlm | null } = {}) {
  return new CheckingItTwice(new SupabaseRepository(supabase, opts.userId), opts.llm ?? null);
}
