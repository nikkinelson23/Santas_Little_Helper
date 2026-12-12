"use client";
/** Pre-visit briefing: what your records say, then ideas clearly marked as suggestions. */
import { useEffect, useState } from "react";
import { assistantApi, type Briefing } from "./api";
import s from "./assistant.module.css";

export function BriefingView(props: { type: "person" | "organization"; id: string }) {
  const [b, setB] = useState<Briefing | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    assistantApi.briefing(props.type, props.id).then((x) => live && setB(x)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [props.type, props.id]);

  if (error) return <p className={s.error} role="alert">{error}</p>;
  if (!b) return <p className={s.meta} aria-live="polite">Preparing your briefing…</p>;

  const { conversationStarters, gestures, status } = b.suggestions;
  return (
    <div>
      <p className={s.eyebrow}>Checking It Twice · Briefing</p>
      <h1 className={s.title}>{b.subjectName}</h1>
      <p className={s.meta}>Everything here comes from your notes, except the gold card, which holds suggestions.</p>

      {b.sections.map((sec) => (
        <section key={sec.key} className={s.card}>
          <h2 className={`${s.section} ${sec.key === "keep_in_mind" ? s.keep : ""}`}>{sec.title}</h2>
          {sec.facts.length ? (
            <ul className={s.factList}>{sec.facts.map((f) => <li key={f.id}>{f.text}</li>)}</ul>
          ) : (
            <p className={s.empty}>{sec.empty}</p>
          )}
        </section>
      ))}

      <section className={s.ideas} aria-label="Suggestions">
        <p className={s.eyebrow}><span className={s.badgeIdea}>Suggestions</span></p>
        {status === "ok" && (conversationStarters.length || gestures.length) ? (
          <>
            {conversationStarters.length > 0 && <h2 className={s.section}>Conversation starters</h2>}
            <ul className={s.factList}>
              {conversationStarters.map((x) => (
                <li key={x.text}>{x.text}<p className={s.because}>Based on: {x.basedOn.join("; ")}</p></li>
              ))}
            </ul>
            {gestures.length > 0 && <h2 className={s.section}>Thoughtful gestures</h2>}
            <ul className={s.factList}>
              {gestures.map((x) => (
                <li key={x.text}>{x.text}<p className={s.because}>Based on: {x.basedOn.join("; ")}</p></li>
              ))}
            </ul>
          </>
        ) : (
          <p className={s.empty}>
            {status === "not_enough_information" ? "Add a few favorite things or a visit note and I'll have ideas next time." : status === "unavailable" ? "Ideas aren't available right now. Your notes above are complete." : "No ideas this time."}
          </p>
        )}
      </section>
    </div>
  );
}
