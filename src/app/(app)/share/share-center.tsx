"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CONTACT_METHODS, CONTACT_METHOD_LABEL, DEFAULT_HEADING, DEFAULT_INTRO, QUESTIONS, QUESTION_BY_KEY, contactFieldsFor, type QuestionKey } from "@/lib/share-forms/questions";
import { api, type Invite, type InviteInput, type Pickers, type Submission, type SubmissionDetail, type PersonSnapshot } from "./api";
import { QrCode, qrPng } from "./qr";
import s from "./share.module.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtBday = (b?: { month: number; day: number; year?: number | null } | null) =>
  b ? `${MONTHS[b.month - 1]} ${b.day}${b.year ? `, ${b.year}` : ""}` : "";
const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export function ShareCenter({ defaultFromName }: { defaultFromName: string }) {
  const [tab, setTab] = useState<"links" | "inbox">("links");
  const [invites, setInvites] = useState<Invite[]>([]);
  const [subs, setSubs] = useState<(Submission & { inviteLabel: string })[]>([]);
  const [pickers, setPickers] = useState<Pickers>({ organizations: [], people: [] });
  const [builder, setBuilder] = useState<{ invite?: Invite } | null>(null);
  const [qr, setQr] = useState<{ invite: Invite; url: string } | null>(null);
  const [review, setReview] = useState<string | null>(null);
  const [toast, setToast] = useState("");

  const load = useCallback(async () => {
    // Contacts load on their own so the picker still works if the links list fails.
    api.options().then(setPickers).catch(() => {});
    const [i, p] = await Promise.all([api.invites(), api.submissions("pending")]);
    setInvites(i.invites); setSubs(p.submissions);
  }, []);
  useEffect(() => { load().catch((e: Error) => setToast(e.message && e.message !== "Internal error" ? e.message : "Couldn't load your links. Pull to refresh.")); }, [load]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(""), 3500); return () => clearTimeout(t); }, [toast]);

  const orgName = (id: string | null) => pickers.organizations.find((o) => o.id === id)?.name;

  async function openQr(inv: Invite) {
    try {
      const { url } = await api.link(inv.id);
      setQr({ invite: inv, url });
    } catch (e) { setToast((e as Error).message || "Couldn't make the QR code. Try again."); }
  }
  const permanent = invites.find((i) => i.isPermanent);
  async function openPermanent() {
    try {
      const r = await api.permanent(defaultFromName);
      await load();
      if (r.url) setQr({ invite: r.invite, url: r.url });
    } catch (e) { setToast((e as Error).message || "Couldn't make the permanent QR code. Try again."); }
  }
  async function toggle(inv: Invite) {
    await (inv.status === "active" ? api.deactivate(inv.id) : api.reactivate(inv.id));
    setToast(inv.status === "active" ? "Link switched off. It stops working right away." : "Link is live again.");
    load();
  }

  return (
    <div className={s.wrap}>
      <header className={s.top}>
        <h1 className={s.h1}>Favorite things forms</h1>
        <p className={s.sub}>Send a link or QR code so people can tell you what they love.</p>
        <div className={s.tabs} role="tablist">
          <button role="tab" aria-selected={tab === "links"} onClick={() => setTab("links")}>Links</button>
          <button role="tab" aria-selected={tab === "inbox"} onClick={() => setTab("inbox")}>
            To review {subs.length > 0 && <span className={s.badge}>{subs.length}</span>}
          </button>
        </div>
      </header>

      {tab === "links" && (
        <section className={s.list}>
          <article className={s.item} data-off={permanent ? permanent.status !== "active" : false}>
            <div className={s.itemHead}>
              <span className={s.kind}>Permanent QR</span>
              {permanent && <span className={s.state}>{permanent.status === "active" ? "Live" : "Off"}</span>}
            </div>
            <h2 className={s.itemTitle}>Your permanent QR code</h2>
            <p className={s.meta}>
              One reusable code for cards, signs and events. It never expires, has no response limit, and needs no login or app.
              {permanent ? ` ${permanent.useCount} ${permanent.useCount === 1 ? "response" : "responses"} so far.` : ""}
            </p>
            <div className={s.actions}>
              <button onClick={openPermanent} disabled={permanent ? permanent.status !== "active" : false}>{permanent ? "Show QR code" : "Create my permanent QR code"}</button>
              {permanent && <button onClick={() => setBuilder({ invite: permanent })}>Edit questions</button>}
              {permanent && <button onClick={() => toggle(permanent)}>{permanent.status === "active" ? "Switch off" : "Switch on"}</button>}
            </div>
          </article>
          <button className={s.primary} onClick={() => setBuilder({})}>New share link</button>
          {invites.length === 0 && <p className={s.empty}>No links yet. Make one for a person, or one for a whole office.</p>}
          {invites.filter((inv) => !inv.isPermanent).map((inv) => (
            <article key={inv.id} className={s.item} data-off={inv.status !== "active"}>
              <div className={s.itemHead}>
                <span className={s.kind}>{inv.kind === "office" ? "Office" : "Individual"}</span>
                <span className={s.state}>{inv.status === "active" ? (inv.maxUses && inv.useCount >= inv.maxUses ? "Answered" : "Live") : "Off"}</span>
              </div>
              <h2 className={s.itemTitle}>{inv.label}</h2>
              <p className={s.meta}>
                {inv.kind === "office" && orgName(inv.organizationId) ? `${orgName(inv.organizationId)} · ` : ""}
                {inv.useCount} {inv.useCount === 1 ? "response" : "responses"} · {inv.questions.length} questions
                {inv.expiresAt ? ` · until ${new Date(inv.expiresAt).toLocaleDateString()}` : ""}
              </p>
              <div className={s.actions}>
                <button onClick={() => openQr(inv)} disabled={inv.status !== "active"}>Share</button>
                <button onClick={() => setBuilder({ invite: inv })}>Edit</button>
                <button onClick={() => toggle(inv)}>{inv.status === "active" ? "Switch off" : "Switch on"}</button>
              </div>
            </article>
          ))}
        </section>
      )}

      {tab === "inbox" && (
        <section className={s.list}>
          {subs.length === 0 && <p className={s.empty}>You&apos;re all caught up. New answers will appear here.</p>}
          {subs.map((sub) => (
            <button key={sub.id} className={s.inboxItem} onClick={() => setReview(sub.id)}>
              <strong>{sub.answers.name || sub.answers.contact?.email || sub.answers.contact?.phone || "Someone (no name given)"}</strong>
              <span>{sub.inviteLabel} · {ago(sub.submittedAt)}</span>
              <span className={s.preview}>{Object.keys(sub.answers).length} details shared</span>
            </button>
          ))}
        </section>
      )}

      {builder && (
        <InviteBuilder
          invite={builder.invite} pickers={pickers} defaultFromName={defaultFromName}
          onClose={() => setBuilder(null)}
          onSaved={async (inv, url) => { setBuilder(null); await load(); if (url) setQr({ invite: inv, url }); else setToast("Saved"); }}
        />
      )}
      {qr && <QrSheet {...qr} onClose={() => setQr(null)} onRotated={(url) => { setQr({ ...qr, url }); setToast("New link made. The old one no longer works."); }} />}
      {review && <Review id={review} pickers={pickers} onClose={() => setReview(null)} onDone={(msg) => { setReview(null); setToast(msg); load(); }} />}
      {toast && <div className={s.toast} role="status">{toast}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function InviteBuilder({ invite, pickers, defaultFromName, onClose, onSaved }: {
  invite?: Invite; pickers: Pickers; defaultFromName: string; onClose: () => void; onSaved: (i: Invite, url?: string) => void;
}) {
  const [f, setF] = useState<InviteInput>(() => invite
    ? { kind: invite.kind, label: invite.label, organizationId: invite.organizationId, personId: invite.personId, fromName: invite.fromName,
        greetingName: invite.greetingName, showOfficeName: invite.showOfficeName, heading: invite.heading, intro: invite.intro,
        questions: invite.questions, expiresAt: invite.expiresAt, maxUses: invite.maxUses }
    : { kind: "individual", label: "", organizationId: null, personId: null, fromName: defaultFromName, greetingName: "", showOfficeName: true,
        heading: DEFAULT_HEADING, intro: DEFAULT_INTRO, questions: QUESTIONS.filter((q) => q.defaultOn).map((q) => q.key), expiresAt: null, maxUses: null });
  const [err, setErr] = useState("");
  const [contactQuery, setContactQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<InviteInput>) => setF((x) => ({ ...x, ...p }));
  const toggleQ = (k: QuestionKey) => set({ questions: f.questions.includes(k) ? f.questions.filter((q) => q !== k) : [...f.questions, k] });

  async function save() {
    setErr("");
    if (!f.label.trim()) return setErr("Give the link a name only you will see, like “Brightwater team”.");
    if (f.kind === "office" && !f.organizationId) return setErr("Pick the office this link is for.");
    if (f.questions.length === 0) return setErr("Pick at least one question.");
    setBusy(true);
    try {
      const body = { ...f, greetingName: f.greetingName?.trim() || null };
      if (invite) onSaved((await api.updateInvite(invite.id, body)).invite);
      else { const r = await api.createInvite(body); onSaved(r.invite, r.url); }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Sheet title={invite ? "Edit link" : "New share link"} onClose={onClose}>
      {!invite && (
        <div className={s.segmented} role="radiogroup" aria-label="Who is it for">
          <button role="radio" aria-checked={f.kind === "individual"} onClick={() => set({ kind: "individual" })}>One person</button>
          <button role="radio" aria-checked={f.kind === "office"} onClick={() => set({ kind: "office" })}>Whole office</button>
        </div>
      )}
      <label className={s.field}><span>Name for this link (only you see this)</span>
        <input value={f.label} onChange={(e) => set({ label: e.target.value })} placeholder={f.kind === "office" ? "Brightwater team, December" : "Marcus"} /></label>

      {f.kind === "office" ? (
        <label className={s.field}><span>Office</span>
          <select value={f.organizationId ?? ""} onChange={(e) => set({ organizationId: e.target.value || null })} disabled={!!invite}>
            <option value="">Choose an office</option>
            {pickers.organizations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select></label>
      ) : (
        <>
          {!invite && (
            <label className={s.field}><span>Search contacts</span>
              <input type="search" value={contactQuery} onChange={(e) => setContactQuery(e.target.value)} placeholder="Type a name or company" /></label>
          )}
          <label className={s.field}><span>Existing contact (optional, helps matching)</span>
            <select value={f.personId ?? ""} disabled={!!invite} onChange={(e) => {
              const p = pickers.people.find((x) => x.id === e.target.value);
              set({ personId: p?.id ?? null, label: f.label || p?.name || "", greetingName: f.greetingName || p?.name.split(" ")[0] || "" });
            }}>
              <option value="">Someone new</option>
              {pickers.people
                .filter((p) => p.id === f.personId || !contactQuery.trim()
                  || `${p.name} ${p.organization ?? ""}`.toLowerCase().includes(contactQuery.trim().toLowerCase()))
                .map((p) => <option key={p.id} value={p.id}>{p.name}{p.organization ? ` · ${p.organization}` : ""}</option>)}
            </select></label>
          <label className={s.field}><span>Greeting (they will see “Hi …!”)</span>
            <input value={f.greetingName ?? ""} onChange={(e) => set({ greetingName: e.target.value })} placeholder="Marcus" /></label>
        </>
      )}

      <label className={s.field}><span>Your name as they will see it</span>
        <input value={f.fromName} onChange={(e) => set({ fromName: e.target.value })} placeholder="Nikki" /></label>
      <label className={s.field}><span>Heading</span>
        <input value={f.heading} onChange={(e) => set({ heading: e.target.value })} /></label>
      <label className={s.field}><span>A short note</span>
        <textarea rows={3} value={f.intro} onChange={(e) => set({ intro: e.target.value })} /></label>

      <fieldset className={s.qpick}>
        <legend>Questions on this form</legend>
        <div className={s.qtools}>
          <button type="button" onClick={() => set({ questions: QUESTIONS.map((q) => q.key) })}>All</button>
          <button type="button" onClick={() => set({ questions: ["name", "business", "birthday", "drink", "dietary"] })}>Quick five</button>
        </div>
        {QUESTIONS.map((q) => (
          <label key={q.key} className={s.check}>
            <input type="checkbox" checked={f.questions.includes(q.key)} onChange={() => toggleQ(q.key)} />
            <span>{q.label}</span>
          </label>
        ))}
      </fieldset>

      {!invite?.isPermanent && <details className={s.more}>
        <summary>Limits</summary>
        <label className={s.field}><span>Stop accepting answers after</span>
          <input type="date" value={f.expiresAt ? f.expiresAt.slice(0, 10) : ""}
            onChange={(e) => set({ expiresAt: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : null })} /></label>
        <label className={s.field}><span>Maximum responses (blank = no limit{f.kind === "individual" && !invite ? "; one-person links default to 1" : ""})</span>
          <input type="number" min={1} inputMode="numeric" value={f.maxUses ?? ""} onChange={(e) => set({ maxUses: e.target.value ? Number(e.target.value) : null })} /></label>
        {f.kind === "office" && (
          <label className={s.check}><input type="checkbox" checked={f.showOfficeName ?? true} onChange={(e) => set({ showOfficeName: e.target.checked })} />
            <span>Show the office name on the form</span></label>
        )}
      </details>}

      {err && <p className={s.error} role="alert">{err}</p>}
      <button className={s.primary} onClick={save} disabled={busy}>{busy ? "Saving…" : invite ? "Save changes" : "Create link and QR code"}</button>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------

function QrSheet({ invite, url, onClose, onRotated }: { invite: Invite; url: string; onClose: () => void; onRotated: (url: string) => void }) {
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const text = invite.kind === "office"
      ? "I'd love to get to know everyone's favorite things! This takes two minutes and every question is optional:"
      : `${invite.greetingName ? `Hi ${invite.greetingName}! ` : ""}I'd love to remember your favorite things. Every question is optional:`;
    if (navigator.share) { try { await navigator.share({ title: invite.heading, text, url }); return; } catch { /* cancelled */ } }
    await navigator.clipboard.writeText(`${text} ${url}`); setCopied(true);
  };
  const download = async () => {
    const blob = await qrPng(url);
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${invite.label.replace(/[^\w-]+/g, "-")}-qr.png` });
    a.click(); URL.revokeObjectURL(a.href);
  };
  const rotate = async () => { onRotated((await api.rotate(invite.id)).url); };
  return (
    <Sheet title={invite.label} onClose={onClose}>
      <div className={s.qrCard}>
        <QrCode url={url} label={invite.label} />
        <p className={s.qrCaption}>{invite.heading}</p>
      </div>
      <p className={s.url}>{url}</p>
      <div className={s.actions}>
        <button className={s.primary} onClick={share}>{copied ? "Copied" : "Send link"}</button>
        <button onClick={async () => { await navigator.clipboard.writeText(url); setCopied(true); }}>Copy link</button>
        <button onClick={download}>Save QR image</button>
        <button onClick={() => window.print()}>Print card</button>
      </div>
      <p className={s.fine}>Anyone with this link can send you answers; nobody can use it to see anything. If it ends up somewhere it shouldn&apos;t, make a new link.</p>
      {invite.isPermanent
        ? <p className={s.fine}>This link never changes, so printed copies keep working. Contact card changes in The Workshop show up automatically.</p>
        : <button className={s.linkBtn} onClick={rotate}>Make a new link (old one stops working)</button>}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------

type Mode = "add" | "replace" | "skip";

function Review({ id, pickers, onClose, onDone }: { id: string; pickers: Pickers; onClose: () => void; onDone: (msg: string) => void }) {
  const [d, setD] = useState<SubmissionDetail | null>(null);
  const [target, setTarget] = useState<string>("new"); // person id or "new"
  const [org, setOrg] = useState<string>("");
  const [vals, setVals] = useState<Record<string, unknown>>({});
  const [modes, setModes] = useState<Partial<Record<QuestionKey, Mode>>>({});
  const [err, setErr] = useState("");
  const [dupWarn, setDupWarn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.submission(id).then((r) => {
      setD(r);
      const strong = r.matches.find((m) => m.level === "strong");
      setTarget(strong?.personId ?? "new");
      setOrg(r.organization?.organizationId ?? "");
      setVals({ ...r.submission.answers, first_name: r.parsedName.first, last_name: r.parsedName.last, nickname: r.parsedName.nickname ?? "" });
    }).catch(() => setErr("Couldn't load this submission."));
  }, [id]);

  const snap: PersonSnapshot | undefined = useMemo(() => d?.snapshots.find((x) => x.id === target), [d, target]);
  const keys = useMemo(() => (d ? (Object.keys(d.submission.answers) as QuestionKey[]).filter((k) => k !== "business") : []), [d]);

  // Default per-field choice: add when nothing on file, keep (skip) when identical, otherwise add alongside.
  useEffect(() => {
    if (!d) return;
    const m: Partial<Record<QuestionKey, Mode>> = {};
    for (const k of keys) {
      if (k === "name") { m.name = target === "new" ? "add" : "skip"; continue; }
      if (k === "contact") { m.contact = "add"; continue; }
      if (k === "birthday") { m.birthday = !snap?.birthday ? "add" : fmtBday(snap.birthday) === fmtBday(d.submission.answers.birthday) ? "skip" : "replace"; continue; }
      const existing = snap?.values[k] ?? [];
      const incoming = String(d.submission.answers[k as keyof typeof d.submission.answers] ?? "").trim().toLowerCase();
      m[k] = existing.some((v) => v.trim().toLowerCase() === incoming) ? "skip" : "add";
    }
    setModes(m);
  }, [d, keys, snap, target]);

  if (!d) return <Sheet title="Review" onClose={onClose}>{err ? <p className={s.error}>{err}</p> : <p>Loading…</p>}</Sheet>;
  const a = d.submission.answers;

  async function approve(allowDuplicate = false) {
    setErr("");
    if (target === "new" && ![vals.first_name, vals.last_name, vals.nickname].some((v) => String(v ?? "").trim())) {
      setErr("Add a first or last name for the new contact.");
      return;
    }
    setBusy(true);
    try {
      await api.approve(id, { action: target === "new" ? "create" : "update", personId: target === "new" ? null : target,
        organizationId: org || null, fields: modes, values: vals, allowDuplicate });
      onDone(target === "new" ? "New contact created" : "Contact updated");
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "possible_duplicate") setDupWarn(true);
      else if (code === "already_reviewed") onDone("Already reviewed");
      else if (code === "invalid") setErr("Add a first or last name for the new contact.");
      else setErr(`Couldn't save: ${(e as Error).message || "please try again."}`);
    } finally { setBusy(false); }
  }
  async function discard() { await api.discard(id); onDone("Discarded"); }

  return (
    <Sheet title="Review new favorites" onClose={onClose}>
      <p className={s.meta}>From “{d.invite?.label}” · {ago(d.submission.submittedAt)}</p>
      {d.duplicateSubmissions.length > 0 && <p className={s.note}>This looks like a repeat of another answer waiting in your inbox.</p>}

      <h3 className={s.h3}>Who is this?</h3>
      <div className={s.choices}>
        {d.matches.map((m) => {
          const p = d.snapshots.find((x) => x.id === m.personId);
          return (
            <label key={m.personId} className={s.choice} data-on={target === m.personId}>
              <input type="radio" name="target" checked={target === m.personId} onChange={() => setTarget(m.personId)} />
              <span>
                <strong>Update {p?.name ?? "existing contact"}</strong>
                <em className={m.level === "strong" ? s.strong : s.possible}>{m.level === "strong" ? "Likely the same person" : "Possible match"}</em>
                <small>{[...m.reasons, ...m.conflicts.map((c) => `Note: ${c}`)].join(" · ")}</small>
              </span>
            </label>
          );
        })}
        <label className={s.choice} data-on={target === "new"}>
          <input type="radio" name="target" checked={target === "new"} onChange={() => setTarget("new")} />
          <span><strong>Create a new contact</strong>{d.matches.length === 0 && <small>No similar contacts found</small>}</span>
        </label>
        <label className={s.field}><span>Or pick another contact</span>
          <select value={d.matches.some((m) => m.personId === target) || target === "new" ? "" : target}
            onChange={async (e) => {
              if (!e.target.value) return;
              setTarget(e.target.value);
            }}>
            <option value="">Search your contacts…</option>
            {pickers.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
      </div>

      <h3 className={s.h3}>Office</h3>
      <label className={s.field}><span>{d.organization ? d.organization.reason : a.business ? `They wrote “${a.business}”` : "Not given"}</span>
        <select value={org} onChange={(e) => setOrg(e.target.value)}>
          <option value="">No office</option>
          {pickers.organizations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select></label>

      {target === "new" && !keys.includes("name") && (
        <label className={s.field}><span>Name for the new contact</span>
          <span className={s.nameRow}>
            <input aria-label="First name" placeholder="First name" value={String(vals.first_name ?? "")} onChange={(e) => setVals({ ...vals, first_name: e.target.value })} />
            <input aria-label="Last name" placeholder="Last name" value={String(vals.last_name ?? "")} onChange={(e) => setVals({ ...vals, last_name: e.target.value })} />
          </span></label>
      )}

      <h3 className={s.h3}>What they shared</h3>
      <ul className={s.answers}>
        {keys.map((k) => {
          const q = QUESTION_BY_KEY[k];
          const existing = k === "birthday" ? (snap?.birthday ? [fmtBday(snap.birthday)] : []) : k === "name" ? (snap ? [snap.name] : []) : snap?.values[k] ?? [];
          return (
            <li key={k} className={s.answer}>
              <span className={s.alabel}>{q.label}</span>
              {k === "name" ? (
                <span className={s.nameRow}>
                  <input aria-label="First name" value={String(vals.first_name ?? "")} onChange={(e) => setVals({ ...vals, first_name: e.target.value })} />
                  <input aria-label="Last name" value={String(vals.last_name ?? "")} onChange={(e) => setVals({ ...vals, last_name: e.target.value })} />
                </span>
              ) : k === "birthday" ? (
                <span className={s.value}>{fmtBday(a.birthday)}</span>
              ) : k === "contact" ? (
                <ContactEditor value={(vals.contact ?? {}) as ContactVal} onChange={(c) => setVals({ ...vals, contact: c })} />
              ) : (
                <textarea rows={1} value={String(vals[k] ?? "")} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} />
              )}
              {target !== "new" && existing.length > 0 && <span className={s.onfile}>On file: {existing.join("; ")}</span>}
              <span className={s.modes} role="radiogroup" aria-label={`${q.label}: what to do`}>
                {(target === "new" ? (["add", "skip"] as Mode[]) : (["add", "replace", "skip"] as Mode[])).map((mo) => (
                  <button key={mo} role="radio" aria-checked={modes[k] === mo} onClick={() => setModes({ ...modes, [k]: mo })}>
                    {mo === "add" ? (target === "new" || existing.length === 0 ? "Save" : "Add") : mo === "replace" ? "Replace" : target === "new" ? "Skip" : "Keep mine"}
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>

      {dupWarn && (
        <div className={s.warn} role="alert">
          <p><strong>A contact with a very similar name already exists.</strong> Update that contact instead, or create a separate one if they really are different people.</p>
          <button onClick={() => approve(true)}>They&apos;re different people, create anyway</button>
        </div>
      )}
      {err && <p className={s.error} role="alert">{err}</p>}
      <div className={s.actions}>
        <button className={s.primary} onClick={() => approve(false)} disabled={busy}>{target === "new" ? "Create contact" : "Update contact"}</button>
        <button onClick={discard}>Discard</button>
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------

type ContactVal = { method?: string; phone?: string; email?: string };
function ContactEditor({ value, onChange }: { value: ContactVal; onChange: (v: ContactVal) => void }) {
  const show = contactFieldsFor(value.method);
  return (
    <span className={s.nameRow} style={{ flexWrap: "wrap" }}>
      <select aria-label="Preferred contact method" value={value.method ?? ""} onChange={(e) => onChange({ ...value, method: e.target.value || undefined })}>
        <option value="">No method chosen</option>
        {CONTACT_METHODS.map((m) => <option key={m.value} value={m.value}>{CONTACT_METHOD_LABEL[m.value]}</option>)}
      </select>
      {show.phone && <input aria-label="Phone" type="tel" placeholder="Phone" value={value.phone ?? ""} onChange={(e) => onChange({ ...value, phone: e.target.value })} />}
      {show.email && <input aria-label="Email" type="email" placeholder="Email" value={value.email ?? ""} onChange={(e) => onChange({ ...value, email: e.target.value })} />}
    </span>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className={s.scrim} onClick={onClose}>
      <div className={s.sheet} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className={s.sheetHead}><h2>{title}</h2><button className={s.close} onClick={onClose} aria-label="Close">×</button></div>
        {children}
      </div>
    </div>
  );
}
