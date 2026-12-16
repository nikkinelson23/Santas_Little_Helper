"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CONTACT_METHODS, contactFieldsFor, type QuestionDef } from "@/lib/share-forms/questions";
import styles from "./share-form.module.css";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const COLOR_IDEAS = [
  ["Evergreen", "#234638"], ["Cranberry", "#93434D"], ["Gold", "#B79A5D"], ["Sky blue", "#7FB2D9"],
  ["Lavender", "#B7A6D6"], ["Sage", "#9CAF88"], ["Coral", "#E9806E"], ["Navy", "#22324F"],
] as const;

type Props = {
  token: string;
  heading: string;
  intro: string;
  fromName: string;
  greetingName: string | null;
  officeName: string | null;
  questions: QuestionDef[];
  turnstileSiteKey: string;
  /** First name on the owner's contact card, or null when there's no card. */
  cardName?: string | null;
};

type Contact = { method: string; phone: string; email: string };
const EMPTY_CONTACT: Contact = { method: "", phone: "", email: "" };

type Birthday = { month: string; day: string; year: string };

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string; reset: (id?: string) => void };
  }
}

export function ShareForm(p: Props) {
  const [text, setText] = useState<Record<string, string>>({});
  const [bday, setBday] = useState<Birthday>({ month: "", day: "", year: "" });
  const [contact, setContact] = useState<Contact>(EMPTY_CONTACT);
  const [cardChoice, setCardChoice] = useState<"open" | "added" | "later">("open");
  const [consent, setConsent] = useState(false);
  const [honeypot, setHoneypot] = useState("");
  const [captcha, setCaptcha] = useState(p.turnstileSiteKey ? "" : "dev");
  const [status, setStatus] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const tsRef = useRef<HTMLDivElement>(null);
  const draftKey = `slh-share-draft:${p.token.slice(0, 8)}`;

  // Keep an unsent draft on this device only, so a dropped connection loses nothing.
  useEffect(() => {
    try {
      const d = JSON.parse(localStorage.getItem(draftKey) ?? "null");
      if (d) { setText(d.text ?? {}); setBday(d.bday ?? { month: "", day: "", year: "" }); setContact({ ...EMPTY_CONTACT, ...(d.contact ?? {}) }); }
    } catch { /* storage unavailable */ }
  }, [draftKey]);
  useEffect(() => {
    try { localStorage.setItem(draftKey, JSON.stringify({ text, bday, contact })); } catch { /* ignore */ }
  }, [draftKey, text, bday, contact]);

  // Cloudflare Turnstile (invisible for most people).
  useEffect(() => {
    if (!p.turnstileSiteKey || !tsRef.current) return;
    const render = () => window.turnstile?.render(tsRef.current!, {
      sitekey: p.turnstileSiteKey, appearance: "interaction-only",
      callback: (t: string) => setCaptcha(t), "expired-callback": () => setCaptcha(""),
    });
    if (window.turnstile) { render(); return; }
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true; s.onload = render;
    document.head.appendChild(s);
  }, [p.turnstileSiteKey]);

  const show = contactFieldsFor(contact.method);
  const contactAnswer = useMemo(() => {
    const c: Record<string, string> = {};
    if (contact.method) c.method = contact.method;
    if (show.phone && contact.phone.trim()) c.phone = contact.phone.trim();
    if (show.email && contact.email.trim()) c.email = contact.email.trim();
    return c;
  }, [contact, show.phone, show.email]);
  const answered = useMemo(
    () => p.questions.filter((q) => (q.kind === "birthday" ? bday.month && bday.day : q.kind === "contact" ? Object.keys(contactAnswer).length > 0 : (text[q.key] ?? "").trim())).length,
    [p.questions, text, bday, contactAnswer],
  );
  const firstName = (text.name ?? "").trim().split(/\s+/)[0] || p.greetingName || "";
  const daysIn = bday.month ? new Date(Number(bday.year) || 2000, Number(bday.month), 0).getDate() : 31;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (answered === 0) { setError("Share at least one little thing first."); return; }
    if (!consent) { setError("Please tick the box to say you're happy to share this."); return; }
    if (!captcha) { setError("One moment, we're checking you're not a robot."); return; }
    if (contactAnswer.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactAnswer.email)) { setError("Please check your email address."); return; }
    if (contactAnswer.phone && contactAnswer.phone.replace(/\D/g, "").length < 7) { setError("Please check your phone number."); return; }

    const answers: Record<string, unknown> = {};
    for (const q of p.questions) {
      if (q.kind === "birthday") {
        if (bday.month && bday.day) answers.birthday = { month: +bday.month, day: +bday.day, ...(bday.year ? { year: +bday.year } : {}) };
      } else if (q.kind === "contact") {
        if (Object.keys(contactAnswer).length) answers.contact = contactAnswer;
      } else if ((text[q.key] ?? "").trim()) answers[q.key] = text[q.key].trim();
    }
    setStatus("sending");
    try {
      const r = await fetch(`/api/v1/public/forms/${encodeURIComponent(p.token)}/submissions`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers, consent: true, website: honeypot || undefined, turnstileToken: captcha }),
      });
      if (r.ok) {
        setStatus("done");
        try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      const j = await r.json().catch(() => ({}));
      setStatus("error");
      setError(
        j.error === "rate_limited" ? "That's a lot of submissions from this device. Please try again in a little while."
        : j.error === "used" ? "This link has already been used. Ask for a fresh one if you'd like to update your answers."
        : j.error === "inactive" ? "This link isn't active anymore."
        : j.error === "bot_check_failed" ? "We couldn't confirm you're human. Please refresh and try again."
        : j.error === "invalid" && Array.isArray(j.issues) && j.issues.length ? `Please check your answers: ${String(j.issues[0]).replace(/^[\w.]+: /, "")}`
        : "Something went wrong. Your answers are saved on this device, so you can try again.",
      );
      if (window.turnstile) { window.turnstile.reset(); setCaptcha(p.turnstileSiteKey ? "" : "dev"); }
    } catch {
      setStatus("error");
      setError("No connection. Your answers are saved on this device, so you can try again.");
    }
  }

  if (status === "done") {
    const who = p.cardName || p.fromName || "me";
    return (
      <section className={styles.card} aria-live="polite">
        <p className={styles.ornament} aria-hidden>✦</p>
        <h1 className={styles.title}>You&apos;re on the Nice List!</h1>
        <p className={styles.lead}>
          Thank you{firstName ? `, ${firstName}` : ""}! {p.fromName ? `${p.fromName} will` : "I'll"} treasure these little details.
        </p>
        {p.cardName && cardChoice === "open" && (
          <div className={styles.cardOffer}>
            <a className={styles.submit} href={`/api/v1/public/forms/${encodeURIComponent(p.token)}/contact-card`}
              onClick={() => setTimeout(() => setCardChoice("added"), 400)}>
              Add {who} to My Contacts
            </a>
            <button type="button" className={styles.later} onClick={() => setCardChoice("later")}>Maybe later</button>
          </div>
        )}
        {cardChoice === "added" && <p className={styles.fine}>Your phone will offer to save the contact. Look for it in your downloads if it doesn&apos;t open on its own.</p>}
        <p className={styles.fine}>You can close this page now. Want something changed or removed later? Just let {p.fromName || "me"} know.</p>
      </section>
    );
  }

  return (
    <form className={styles.card} onSubmit={submit} noValidate>
      <header className={styles.header}>
        <p className={styles.ornament} aria-hidden>✦</p>
        {p.greetingName && <p className={styles.greeting}>Hi {p.greetingName}!</p>}
        <h1 className={styles.title}>{p.heading}</h1>
        {p.intro && <p className={styles.lead}>{p.intro}</p>}
        <p className={styles.from}>
          {p.fromName ? <>From <strong>{p.fromName}</strong></> : null}
          {p.officeName ? <>{p.fromName ? " · " : ""}for the team at <strong>{p.officeName}</strong></> : null}
        </p>
        <p className={styles.optional}>Every question is optional. Skip anything you like.</p>
      </header>

      <ol className={styles.questions}>
        {p.questions.map((q) => (
          <li key={q.key} className={styles.q}>
            {q.kind === "contact" ? (
              <fieldset className={styles.fieldset}>
                <legend className={styles.label}>{q.label}</legend>
                {q.hint && <p className={styles.hint}>{q.hint}</p>}
                <div className={styles.methods} role="radiogroup" aria-label="Preferred contact method">
                  {CONTACT_METHODS.map((m) => (
                    <button key={m.value} type="button" role="radio" aria-checked={contact.method === m.value} className={styles.method}
                      onClick={() => setContact({ ...contact, method: contact.method === m.value ? "" : m.value })}>
                      {m.label}
                    </button>
                  ))}
                </div>
                {show.phone && (
                  <label className={styles.field}>
                    <span className={styles.hint}>Mobile number</span>
                    <input type="tel" inputMode="tel" autoComplete="tel" maxLength={30} placeholder="(555) 123-4567"
                      value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} />
                  </label>
                )}
                {show.email && (
                  <label className={styles.field}>
                    <span className={styles.hint}>Email</span>
                    <input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254}
                      placeholder="you@example.com" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
                  </label>
                )}
              </fieldset>
            ) : q.kind === "birthday" ? (
              <fieldset className={styles.fieldset}>
                <legend className={styles.label}>{q.label}</legend>
                {q.hint && <p className={styles.hint}>{q.hint}</p>}
                <div className={styles.bday}>
                  <select aria-label="Month" value={bday.month} onChange={(e) => setBday({ ...bday, month: e.target.value })}>
                    <option value="">Month</option>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                  <select aria-label="Day" value={bday.day} onChange={(e) => setBday({ ...bday, day: e.target.value })}>
                    <option value="">Day</option>
                    {Array.from({ length: daysIn }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                  </select>
                  <input aria-label="Year (optional)" inputMode="numeric" placeholder="Year (optional)" maxLength={4}
                    value={bday.year} onChange={(e) => setBday({ ...bday, year: e.target.value.replace(/\D/g, "") })} />
                </div>
              </fieldset>
            ) : (
              <label className={styles.field}>
                <span className={styles.label}>{q.label}</span>
                {q.hint && <span className={styles.hint}>{q.hint}</span>}
                {q.kind === "longtext" ? (
                  <textarea rows={3} maxLength={q.maxLength} placeholder={q.placeholder}
                    value={text[q.key] ?? ""} onChange={(e) => setText({ ...text, [q.key]: e.target.value })} />
                ) : (
                  <input type="text" maxLength={q.maxLength} placeholder={q.placeholder}
                    autoComplete={q.key === "name" ? "name" : q.key === "business" ? "organization" : "off"}
                    value={text[q.key] ?? ""} onChange={(e) => setText({ ...text, [q.key]: e.target.value })} />
                )}
                {q.kind === "color" && (
                  <span className={styles.swatches}>
                    {COLOR_IDEAS.map(([name, hex]) => (
                      <button key={name} type="button" className={styles.swatch} style={{ background: hex }}
                        aria-label={name} aria-pressed={text.color === name}
                        onClick={() => setText({ ...text, color: name })} />
                    ))}
                  </span>
                )}
              </label>
            )}
          </li>
        ))}
      </ol>

      {/* Honeypot: hidden from people and screen readers. */}
      <div className={styles.hp} aria-hidden>
        <label>Website <input tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} /></label>
      </div>

      <section className={styles.privacy} aria-labelledby="privacy-h">
        <h2 id="privacy-h">Your privacy</h2>
        <ul>
          <li>Your answers go only to {p.fromName || "the person who sent this link"}, to help remember the little things. They are never sold, shared or used for advertising.</li>
          <li>Nothing here is public. This link lets you send answers; it can't show you, or anyone else, what's been saved.</li>
          <li>Every question is optional. No account or app needed.</li>
          <li>You can ask {p.fromName || "them"} to change or delete what you shared at any time.</li>
        </ul>
        <label className={styles.consent}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>I&apos;m happy to share these details with {p.fromName || "the sender"}.</span>
        </label>
      </section>

      <div ref={tsRef} className={styles.turnstile} />

      {error && <p className={styles.error} role="alert">{error}</p>}

      <div className={styles.footer}>
        <span className={styles.progress} aria-live="polite">{answered} of {p.questions.length} answered</span>
        <button type="submit" className={styles.submit} disabled={status === "sending"}>
          {status === "sending" ? "Sending…" : "Send my favorites"}
        </button>
      </div>
    </form>
  );
}
