"use client";
/**
 * Review before saving. Nothing from a voice note is written until the user
 * taps Save, and only the checked items are written. Conflicts with saved
 * details must be resolved, and suggestions are labeled as suggestions.
 */
import { useMemo, useState } from "react";
import { assistantApi, type ApplyDecisions, type ReviewPayload, type VoiceNoteRecord } from "./api";
import s from "./assistant.module.css";

type Item = ReviewPayload["items"][number];
type Resolution = "add" | "replace" | "keep_existing";
interface ItemState { accept: boolean; resolution?: Resolution; edits?: Record<string, string | number> }

const SECTION_ORDER = ["Favorite Things", "Important Dates", "Santa's Notebook", "Making Spirits Bright", "Checking It Twice"] as const;
const SECTION_HINT: Record<string, string> = {
  "Favorite Things": "Preferences and favorites",
  "Important Dates": "Birthdays and occasions",
  "Santa's Notebook": "The visit and what you talked about",
  "Making Spirits Bright": "Appreciation and thoughtful gestures",
  "Checking It Twice": "Follow-ups and promises",
};

function initialState(review: ReviewPayload): Record<string, ItemState> {
  return Object.fromEntries(review.items.map((i) => [i.id, { accept: i.defaultSelected }]));
}

function blockingReason(item: Item, st: ItemState, review: ReviewPayload, choices: Record<string, string | null>): string | null {
  if (!st.accept) return null;
  const ent = item.subjectRef ? review.entities.find((e) => e.ref === item.subjectRef) : undefined;
  if (ent?.status === "ambiguous" && !(ent.ref in choices)) return `Choose which ${ent.spokenName} first.`;
  if (item.status === "conflict" && !st.resolution) return item.needsDecision;
  if (item.status === "incomplete" && !st.edits) return item.needsDecision;
  return null;
}

export function ReviewScreen(props: { note: VoiceNoteRecord; onDone: (result: VoiceNoteRecord | null) => void }) {
  const [note, setNote] = useState(props.note);
  const review = note.review!;
  const [state, setState] = useState(() => initialState(review));
  const [choices, setChoices] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);

  const blockers = useMemo(() => review.items.map((i) => blockingReason(i, state[i.id], review, choices)).filter(Boolean), [review, state, choices]);
  const selected = review.items.filter((i) => state[i.id]?.accept && i.status !== "duplicate").length;

  const update = (id: string, patch: Partial<ItemState>) => setState((st) => ({ ...st, [id]: { ...st[id], ...patch } }));

  async function chooseEntity(ref: string, id: string | null) {
    const next = { ...choices, [ref]: id };
    setChoices(next);
    setBusy(true);
    try {
      const refreshed = await assistantApi.refreshReview(note.id, next);
      setNote(refreshed);
      setState((prev) => {
        const fresh = initialState(refreshed.review!);
        for (const k of Object.keys(fresh)) if (prev[k]) fresh[k] = { ...fresh[k], accept: prev[k].accept };
        return fresh;
      });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    const decisions: ApplyDecisions = {
      entities: Object.fromEntries(Object.entries(choices).filter(([, v]) => v).map(([k, v]) => [k, { id: v! }])),
      items: Object.fromEntries(review.items.map((i) => [i.id, { accept: !!state[i.id]?.accept, resolution: state[i.id]?.resolution, edits: state[i.id]?.edits }])),
    };
    try {
      props.onDone(await assistantApi.save(note.id, decisions));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    setBusy(true);
    await assistantApi.discard(note.id).catch(() => undefined);
    props.onDone(null);
  }

  return (
    <div className={s.review}>
      <header className={s.reviewHeader}>
        <p className={s.eyebrow}>Santa&apos;s Notebook · Review</p>
        <h2 className={s.title}>Here&apos;s what I heard</h2>
        <p className={s.summary}>{review.summary}</p>
        <button type="button" className={s.link} onClick={() => setShowTranscript((v) => !v)}>{showTranscript ? "Hide" : "Show"} what you said</button>
        {showTranscript && <blockquote className={s.transcript}>{review.transcript}</blockquote>}
        <p className={s.legend}><span className={s.badgeFact}>From your note</span> <span className={s.badgeIdea}>Suggestion</span> Nothing is saved until you tap Save.</p>
        {review.organizedBy === "rules" && <p className={s.meta}>Organized with simple matching. If I missed something, add it from the profile.</p>}
      </header>

      {review.entities.length > 0 && (
        <section className={s.card}>
          <h3 className={s.section}>Who</h3>
          {review.entities.map((e) => (
            <div key={e.ref} className={s.entity}>
              <span className={s.entityName}>{e.displayName}</span>
              {e.status === "matched" && <span className={s.ok}>Matched</span>}
              {e.status === "new" && <span className={s.flag}>New {e.kind === "person" ? "contact" : "office"}</span>}
              {(e.status === "ambiguous" || e.options.length > 1 || e.status === "new") && (
                <select aria-label={`Who is ${e.spokenName}?`} value={choices[e.ref] ?? (e.status === "ambiguous" ? "" : e.matchedId ?? "__new")} onChange={(ev) => chooseEntity(e.ref, ev.target.value === "__new" ? null : ev.target.value)} disabled={busy}>
                  {e.status === "ambiguous" && !(e.ref in choices) && <option value="" disabled>Which {e.spokenName}?</option>}
                  {e.options.map((o) => <option key={o.id} value={o.id}>{o.name}{o.detail ? ` · ${o.detail}` : ""}</option>)}
                  <option value="__new">Someone new: &quot;{e.spokenName}&quot;</option>
                </select>
              )}
            </div>
          ))}
        </section>
      )}

      {SECTION_ORDER.map((section) => {
        const items = review.items.filter((i) => i.section === section);
        if (!items.length) return null;
        return (
          <section key={section} className={s.card}>
            <h3 className={s.section}>{section}</h3>
            <p className={s.hint}>{SECTION_HINT[section]}</p>
            {items.map((item) => <ReviewItemCard key={item.id} item={item} st={state[item.id]} onChange={(p) => update(item.id, p)} />)}
          </section>
        );
      })}

      {review.questions.length > 0 && (
        <section className={s.card}>
          <h3 className={s.section}>A few questions</h3>
          <ul>{review.questions.map((q) => <li key={q}>{q}</li>)}</ul>
        </section>
      )}

      <footer className={s.saveBar}>
        {error && <p className={s.error} role="alert">{error}</p>}
        {blockers.length > 0 && <p className={s.blocker}>{blockers.length} {blockers.length === 1 ? "item needs" : "items need"} your answer before saving.</p>}
        <div className={s.saveRow}>
          <button type="button" className={s.secondary} onClick={discard} disabled={busy}>Discard</button>
          <button type="button" className={s.primary} onClick={save} disabled={busy || blockers.length > 0 || selected === 0}>
            {busy ? "Saving…" : `Save ${selected} ${selected === 1 ? "update" : "updates"}`}
          </button>
        </div>
      </footer>
    </div>
  );
}

function ReviewItemCard({ item, st, onChange }: { item: Item; st: ItemState; onChange: (p: Partial<ItemState>) => void }) {
  const isIdea = item.basis === "suggestion";
  const needsDate = item.status === "incomplete" && (item.type === "follow_up" || item.type === "important_date");
  return (
    <article className={`${s.item} ${item.status === "conflict" ? s.itemConflict : ""} ${item.status === "unsupported" ? s.itemWarn : ""}`}>
      <label className={s.itemTop}>
        <input type="checkbox" checked={st.accept} onChange={(e) => onChange({ accept: e.target.checked })} disabled={item.status === "duplicate"} />
        <span className={s.itemTitle}>{item.title}</span>
        <span className={isIdea ? s.badgeIdea : s.badgeFact}>{isIdea ? "Suggestion" : "From your note"}</span>
      </label>
      {item.subjectName && <p className={s.meta}>{item.subjectName}{item.proposal.dateIso ? ` · ${item.proposal.dateIso}` : ""}</p>}
      {item.proposal.value !== undefined && st.accept && (
        <input className={s.inlineEdit} aria-label="Edit detail" defaultValue={item.proposal.value} onChange={(e) => onChange({ edits: { ...st.edits, value: e.target.value } })} />
      )}
      {needsDate && st.accept && (
        <input type="date" className={s.inlineEdit} aria-label="Pick a date" defaultValue={item.type === "follow_up" ? item.proposal.dateIso : undefined}
          onChange={(e) => {
            const [y, m, d] = e.target.value.split("-").map(Number);
            onChange({ edits: item.type === "follow_up" ? { dateIso: e.target.value } : { month: m, day: d, ...(item.proposal.dateKind === "event" ? { year: y, dateIso: e.target.value } : {}) } });
          }} />
      )}
      <p className={s.evidence}>{isIdea ? "Because you said" : "You said"}: &ldquo;{item.evidence}&rdquo;</p>
      {item.notes.map((n) => <p key={n} className={s.note}>{n}</p>)}
      {item.status === "conflict" && st.accept && (
        <div className={s.conflict} role="group" aria-label="Resolve conflict">
          <p>{item.needsDecision}</p>
          {item.existing.length > 0 && <p className={s.meta}>Saved: {item.existing.map((e) => e.text).join(", ")}</p>}
          <div className={s.choiceRow}>
            {item.type === "preference" && <Choice on={st.resolution === "add"} onClick={() => onChange({ resolution: "add" })}>Keep both</Choice>}
            <Choice on={st.resolution === "replace"} onClick={() => onChange({ resolution: "replace" })}>Use the new one</Choice>
            <Choice on={st.resolution === "keep_existing"} onClick={() => onChange({ resolution: "keep_existing" })}>Keep saved</Choice>
          </div>
        </div>
      )}
    </article>
  );
}

function Choice(props: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" className={props.on ? s.choiceOn : s.choice} aria-pressed={props.on} onClick={props.onClick}>{props.children}</button>;
}
