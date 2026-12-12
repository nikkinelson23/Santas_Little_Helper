/**
 * Step 1 of the voice pipeline: speech to text.
 *
 * Provider-neutral interface with a Deepgram (Nova-3) adapter. The vendor is
 * still an open decision in the architecture plan; another provider only needs
 * to implement `Transcriber`. Contact and office names are sent as key terms
 * so names like "Okafor" transcribe correctly.
 */
export interface TranscriptResult {
  text: string;
  confidence: number | null;
  durationSeconds: number | null;
  provider: string;
}

export type AudioInput =
  | { kind: "bytes"; data: ArrayBuffer | Uint8Array; mimeType: string }
  | { kind: "url"; url: string }; // short-lived signed URL from the private voice-notes bucket

export interface Transcriber {
  transcribe(audio: AudioInput, opts?: { keyTerms?: string[]; language?: string }): Promise<TranscriptResult>;
}

export class TranscriptionError extends Error {}

export class DeepgramTranscriber implements Transcriber {
  constructor(
    private readonly apiKey: string = process.env.DEEPGRAM_API_KEY ?? "",
    private readonly model = process.env.SLH_STT_MODEL ?? "nova-3",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async transcribe(audio: AudioInput, opts: { keyTerms?: string[]; language?: string } = {}): Promise<TranscriptResult> {
    if (!this.apiKey) throw new TranscriptionError("DEEPGRAM_API_KEY is not set");
    const params = new URLSearchParams({ model: this.model, smart_format: "true", punctuate: "true", language: opts.language ?? "en" });
    // Nova-3 key terms: plain words, one parameter per term.
    for (const term of (opts.keyTerms ?? []).slice(0, 50)) {
      const clean = term.replace(/[,;:]/g, " ").trim();
      if (clean) params.append("keyterm", clean);
    }
    const init: RequestInit =
      audio.kind === "url"
        ? { method: "POST", headers: { Authorization: `Token ${this.apiKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ url: audio.url }) }
        : { method: "POST", headers: { Authorization: `Token ${this.apiKey}`, "Content-Type": audio.mimeType }, body: audio.data as BodyInit };
    const res = await this.fetchImpl(`https://api.deepgram.com/v1/listen?${params}`, init);
    if (!res.ok) throw new TranscriptionError(`Transcription failed (${res.status})`);
    const json = (await res.json()) as {
      metadata?: { duration?: number };
      results?: { channels?: { alternatives?: { transcript?: string; confidence?: number }[] }[] };
    };
    const alt = json.results?.channels?.[0]?.alternatives?.[0];
    const text = alt?.transcript?.trim() ?? "";
    if (!text) throw new TranscriptionError("No speech was detected in the recording");
    return { text, confidence: alt?.confidence ?? null, durationSeconds: json.metadata?.duration ?? null, provider: `deepgram:${this.model}` };
  }
}

/** Names to bias recognition toward: people, nicknames and offices. */
export function keyTermsFrom(names: string[]): string[] {
  return [...new Set(names.map((n) => n.trim()).filter((n) => n.length > 2))].slice(0, 50);
}
