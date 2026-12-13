"use client";
/**
 * The Little Ledger capture. Tap the mic and talk, or type. Dictation uses the
 * browser's built-in speech recognition (free; no audio is uploaded to us).
 * The words land in the box so you can fix anything before organizing.
 */
import { useEffect, useRef, useState } from "react";
import { assistantApi, type VoiceNoteRecord } from "./api";
import s from "./assistant.module.css";

// Minimal typings for the Web Speech API (not in TypeScript's DOM lib everywhere).
interface SpeechResultEvent { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean;
  start(): void; stop(): void;
  onresult: ((e: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}
type RecognitionCtor = new () => Recognition;

function getRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function VoiceCapture(props: {
  startedFrom?: { type: "person" | "organization"; id: string };
  onReady: (note: VoiceNoteRecord) => void;
}) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [listening, setListening] = useState(false);
  const [text, setText] = useState("");
  const [interim, setInterim] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const wantOn = useRef(false);

  useEffect(() => {
    setSupported(!!getRecognition());
    return () => { wantOn.current = false; rec.current?.stop(); };
  }, []);

  function start() {
    const Ctor = getRecognition();
    if (!Ctor) return;
    setError(null);
    const r = new Ctor();
    r.lang = navigator.language || "en-US";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      let finalText = "";
      let pending = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript;
        else pending += res[0].transcript;
      }
      if (finalText) setText((t) => (t ? `${t.trimEnd()} ` : "") + finalText.trim());
      setInterim(pending);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        wantOn.current = false;
        setError("Microphone access is off. Allow it in your browser settings, or type your note.");
      }
    };
    // Some browsers stop after a pause; keep going until the user taps stop.
    r.onend = () => {
      setInterim("");
      if (wantOn.current) { try { r.start(); return; } catch { /* fall through */ } }
      setListening(false);
    };
    rec.current = r;
    wantOn.current = true;
    r.start();
    setListening(true);
  }

  function stop() {
    wantOn.current = false;
    rec.current?.stop();
    setListening(false);
  }

  async function organize() {
    if (listening) stop();
    const note = text.trim();
    if (!note) return;
    setBusy(true);
    setError(null);
    try {
      const result = await assistantApi.createFromText(note, props.startedFrom);
      if (result.status === "failed") throw new Error("I couldn't organize this note. Your words are still here; try again.");
      setText("");
      props.onReady(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={s.capture} aria-live="polite">
      {supported && (
        <>
          <button type="button" className={`${s.mic} ${listening ? s.micOn : ""}`} onClick={listening ? stop : start} disabled={busy} aria-label={listening ? "Stop dictating" : "Dictate a note"} aria-pressed={listening}>
            <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              {listening ? <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" /> : <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>}
            </svg>
          </button>
          <p className={s.captureLabel}>{listening ? "Listening… tap to stop" : "Tap and tell me what happened"}</p>
        </>
      )}
      {supported === false && (
        <p className={s.meta}>Tip: tap the microphone on your keyboard to dictate into the box below.</p>
      )}
      <div className={s.typeBox}>
        <label htmlFor="note-text" className={s.eyebrow}>Your note</label>
        <textarea
          id="note-text"
          rows={5}
          value={interim ? `${text}${text ? " " : ""}${interim}` : text}
          onChange={(e) => setText(e.target.value)}
          readOnly={listening}
          placeholder="Stopped by Brightwater Dental. Priya's birthday is December 22…"
        />
        <button type="button" className={s.primary} onClick={organize} disabled={busy || !text.trim()}>
          {busy ? "Organizing…" : "Organize my note"}
        </button>
      </div>
      <p className={s.disclosure}>
        For your own notes after a visit, not for recording other people. Dictation uses your browser&apos;s built-in speech service; only the text is saved.
      </p>
      {error && <p className={s.error} role="alert">{error}</p>}
    </section>
  );
}
