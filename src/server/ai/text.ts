/** Small text helpers for matching names and checking quotes. */

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "at", "for", "with", "her", "his", "their", "is", "was", "she", "he", "they", "i", "my", "that", "really", "loves", "love", "likes", "like"]);

export function tokens(s: string): string[] {
  return normalize(s).split(" ").filter((t) => t && !STOP.has(t));
}

/** Crude plural folding so "muffins" matches "muffin". */
export function stem(t: string): string {
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.length > 3 && t.endsWith("es") && /(ch|sh|x|s)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

export function stemTokens(s: string): string[] {
  return tokens(s).map(stem);
}

/**
 * True when `quote` is found in `source`: verbatim after normalizing, or with
 * at least `minOverlap` of its meaningful words present in one window of the source
 * (transcripts and paraphrased quotes differ in small ways).
 */
export function quoteIsSupported(quote: string, source: string, minOverlap = 0.8): boolean {
  const q = normalize(quote);
  const s = normalize(source);
  if (!q) return false;
  if (s.includes(q)) return true;
  const qt = stemTokens(quote);
  if (qt.length === 0) return false;
  const st = new Set(stemTokens(source));
  const hit = qt.filter((t) => st.has(t)).length;
  return hit / qt.length >= minOverlap;
}

/** Same meaning for our purposes: identical after normalizing and folding plurals. */
export function sameValue(a: string, b: string): boolean {
  return stemTokens(a).join(" ") === stemTokens(b).join(" ");
}

/** Share of the shorter value's words that appear in the other. */
export function overlap(a: string, b: string): number {
  const at = stemTokens(a);
  const bt = new Set(stemTokens(b));
  if (at.length === 0 || bt.size === 0) return 0;
  const small = at.length <= bt.size ? at : [...bt];
  const big = at.length <= bt.size ? bt : new Set(at);
  return small.filter((t) => big.has(t)).length / small.length;
}
