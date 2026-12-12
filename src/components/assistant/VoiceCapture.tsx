"use client";
/**
 * Santa's Notebook capture: tap the mic, talk, tap again. Or type instead.
 * Recording is for the user's own dictated notes; the disclosure says so.
 */
import { useEffect, useRef, useState } from "react";
import { assistantApi, uploadRecording, type VoiceNoteRecord } from "./api";
import s from "./assistant.module.css";

type Phase = "idle" | "recording" | "working" | "error";
const MAX_SECONDS = 180;

function pickMimeType(): string {
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return types.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t)) ?? "";
}

export function VoiceCapture(props: {
  startedFrom?: { type: "person" | "organization"; id: string };
  onReady: (note: VoiceNoteRecord) => void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const lastBlob = useRef<Blob | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); recorder.current?.stream.getTracks().forEach((t) => t.stop()); }, []);

  async function start() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = pickMimeType();
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunks.current = [];
      rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        lastBlob.current = new Blob(chunks.current, { type: rec.mimeType || "audio/webm" });
        void send(lastBlob.current);
      };
      rec.start(1000);
      recorder.current = rec;
      setSeconds(0);
      setPhase("recording");
      timer.current = setInterval(() => setSeconds((n) => { if (n + 1 >= MAX_SECONDS) stop(); return n + 1; }), 1000);
    } catch {
      setError("Microphone access is off. Allow it in your browser settings, or type your note instead.");
      setTyping(true);
    }
  }

  function stop() {
    if (timer.current) clearInterval(timer.current);
    if (recorder.current?.state === "recording") recorder.current.stop();
  }

  async function send(blob: Blob) {
    setPhase("working");
    try {
      const path = await uploadRecording(blob);
      finish(await assistantApi.createFromAudio(path, props.startedFrom));
    } catch (e) {
      setPhase("error");
      setError(e instanceof Error ? e.message : "Something went wrong.");
    }
  }

  async function sendText() {
    if (!text.trim()) return;
    setPhase("working");
    try {
      finish(await assistantApi.createFromText(text.trim(), props.startedFrom));
    } catch (e) {
      setPhase("error");
      setError(e instanceof Error ? e.message : "Something went wrong.");
    }
  }

  function finish(note: VoiceNoteRecord) {
    if (note.status === "failed") {
      setPhase("error");
      setError(note.transcript ? "I couldn't organize this note. Your words are saved; try again in a moment." : note.error ?? "I couldn't hear anything in that recording.");
      return;
    }
    setPhase("idle");
    setText("");
    props.onReady(note);
  }

  const mm = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <section className={s.capture} aria-live="polite">
      {!typing ? (
        <>
          <button
            type="button"
            className={`${s.mic} ${phase === "recording" ? s.micOn : ""}`}
            onClick={phase === "recording" ? stop : start}
            disabled={phase === "working"}
            aria-label={phase === "recording" ? "Stop recording" : "Record a note"}
          >
            <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              {phase === "recording" ? <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" /> : <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>}
            </svg>
          </button>
          <p className={s.captureLabel}>
            {phase === "recording" ? `Listening… ${mm}  ·  tap to finish` : phase === "working" ? "Organizing your note…" : "Tap and tell me what happened"}
          </p>
          <p className={s.disclosure}>For your own notes after a visit. Please don't record other people without their knowledge.</p>
        </>
      ) : (
        <div className={s.typeBox}>
          <label htmlFor="note-text" className={s.eyebrow}>Type your note</label>
          <textarea id="note-text" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Stopped by Oakwood Insurance. Sarah's birthday is January 15…" />
          <button type="button" className={s.primary} onClick={sendText} disabled={phase === "working" || !text.trim()}>
            {phase === "working" ? "Organizing…" : "Organize my note"}
          </button>
        </div>
      )}
      {error && <p className={s.error} role="alert">{error}</p>}
      {phase === "error" && lastBlob.current && !typing && (
        <button type="button" className={s.link} onClick={() => send(lastBlob.current!)}>Try again</button>
      )}
      <button type="button" className={s.link} onClick={() => setTyping((t) => !t)} disabled={phase === "recording" || phase === "working"}>
        {typing ? "Use the microphone instead" : "Type instead"}
      </button>
    </section>
  );
}
