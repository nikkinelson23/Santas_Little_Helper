"use client";
import { useState } from "react";
import { VoiceCapture } from "@/components/assistant/VoiceCapture";
import { ReviewScreen } from "@/components/assistant/ReviewScreen";
import type { VoiceNoteRecord } from "@/components/assistant/api";

export function NotebookClient() {
  const [note, setNote] = useState<VoiceNoteRecord | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  if (note?.review) {
    return (
      <ReviewScreen
        note={note}
        onDone={(result) => {
          setNote(null);
          const n = result?.result?.saved.length ?? 0;
          setSaved(result ? `Saved ${n} ${n === 1 ? "update" : "updates"} to your notebook.` : "Discarded. Nothing was saved.");
        }}
      />
    );
  }
  return (
    <>
      {saved && <p className="card" role="status">{saved}</p>}
      <VoiceCapture onReady={(n) => { setSaved(null); setNote(n); }} />
    </>
  );
}
