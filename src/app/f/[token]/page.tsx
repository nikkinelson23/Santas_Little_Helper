import "server-only";
/**
 * Public share-form page: /f/<token>
 * No login, no app download. Renders only the invite's own wording and question
 * list; nothing about the owner's contacts, notes or history ever reaches it.
 */
import type { Metadata, Viewport } from "next";
import { QUESTION_BY_KEY, type QuestionKey } from "@/lib/share-forms/questions";
import { SupabaseShareFormsDb } from "@/server/share-forms/supabase-db";
import { createAdminClient } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env.server";
import { hashToken, isWellFormedToken } from "@/server/share-forms/tokens";
import { ShareForm } from "./share-form";
import { missingShareConfig } from "@/server/share-forms";
import styles from "./share-form.module.css";
import { SiteFooter } from "@/components/brand/MakersMark";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "A few of your favorite things",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const viewport: Viewport = { themeColor: "#234638", width: "device-width", initialScale: 1 };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const misconfigured = missingShareConfig().length > 0;
  if (misconfigured) console.error(`Share form page disabled: missing ${missingShareConfig().join(", ")}`);
  const db = misconfigured ? null : new SupabaseShareFormsDb(createAdminClient(), createAdminClient());
  const form = !db
    ? { state: "unavailable" as const }
    : isWellFormedToken(token)
    ? await db.publicForm(hashToken(token))
    : { state: "not_found" as const };

  if (form.state !== "open") {
    return (
      <main className={styles.page}>
        <section className={styles.card}>
          <p className={styles.ornament} aria-hidden>✦</p>
          <h1 className={styles.title}>{form.state === "used" ? "Thanks, this one's already been filled in" : form.state === "unavailable" ? "This form isn't available right now" : "This link isn't active anymore"}</h1>
          <p className={styles.lead}>
            {form.state === "used"
              ? "Your answers were received. If you'd like to change something, just ask for a fresh link."
              : form.state === "unavailable"
              ? "Please try again a little later, or let the person who sent it know."
              : "It may have expired or been switched off. If you were expecting a form, ask the person who sent it for a new link."}
          </p>
        </section>
        <SiteFooter className={styles.pageFooter} />
      </main>
    );
  }

  // Only the first name is sent to the page; the card itself downloads from the API.
  const card = await db!.publicContactCard(hashToken(token)).catch(() => null);
  const cardName = card ? (card.fullName.trim().split(/\s+/)[0] || form.fromName || "me") : null;
  const questions = (form.questions ?? []).filter((k): k is QuestionKey => k in QUESTION_BY_KEY).map((k) => QUESTION_BY_KEY[k]);
  return (
    <main className={styles.page}>
      <ShareForm
        token={token}
        heading={form.heading ?? ""}
        intro={form.intro ?? ""}
        fromName={form.fromName ?? ""}
        greetingName={form.greetingName ?? null}
        officeName={form.officeName ?? null}
        questions={questions}
        turnstileSiteKey={serverEnv.TURNSTILE_SITE_KEY ?? ""}
        cardName={cardName}
      />
      <SiteFooter className={styles.pageFooter} />
    </main>
  );
}
