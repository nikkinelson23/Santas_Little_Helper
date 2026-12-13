"use client";
/** Natural-language search. Answers are stored records only; the line above the results says what was looked up. */
import { useState } from "react";
import { assistantApi, type SearchAnswer } from "./api";
import s from "./assistant.module.css";

const EXAMPLES = [
  "Who likes caramel coffee?",
  "Which offices haven't I visited in the last 30 days?",
  "Who has a birthday next week?",
  "What did I bring to Brightwater Dental last time?",
  "Which contacts am I overdue to follow up with?",
];

export function AskBox(props: { profileHref?: (type: "person" | "organization", id: string) => string }) {
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask(question: string) {
    if (question.trim().length < 2) return;
    setQ(question);
    setBusy(true);
    setError(null);
    try {
      setAnswer(await assistantApi.search(question.trim()));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't search right now.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <form className={s.askForm} onSubmit={(e) => { e.preventDefault(); void ask(q); }} role="search">
        <input aria-label="Ask about your people" placeholder="Ask about your people…" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
        <button type="submit" disabled={busy}>{busy ? "…" : "Ask"}</button>
      </form>
      {!answer && (
        <div className={s.chips}>{EXAMPLES.map((x) => <button key={x} type="button" className={s.chip} onClick={() => ask(x)}>{x}</button>)}</div>
      )}
      {error && <p className={s.error} role="alert">{error}</p>}
      {answer && (
        <section className={s.card} aria-live="polite">
          <p className={s.interp}>Looked for: {answer.interpretation}</p>
          {answer.results.length === 0 ? (
            <p className={s.empty}>{answer.emptyMessage}</p>
          ) : (
            answer.results.map((r, i) => {
              const href = r.subject && props.profileHref ? props.profileHref(r.subject.type, r.subject.id) : undefined;
              const body = (<><span className={s.resultTitle}>{r.title}</span><br /><span className={s.meta}>{r.detail}</span></>);
              return href ? <a key={i} className={s.result} href={href}>{body}</a> : <div key={i} className={s.result}>{body}</div>;
            })
          )}
        </section>
      )}
    </div>
  );
}
