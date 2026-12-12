/** Value conversions between Postgres (via PostgREST) and the API. */

/** numeric(12,2) (number or string from PostgREST) <-> integer cents, without float drift. */
export function toCents(v: string | number | null | undefined): number | null {
  if (v == null) return null;
  const s = typeof v === "number" ? v.toFixed(2) : v;
  const neg = s.startsWith("-");
  const [whole, frac = ""] = s.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return neg ? -cents : cents;
}

export function fromCents(c: number | null | undefined): string | null {
  if (c == null) return null;
  const sign = c < 0 ? "-" : "";
  const a = Math.abs(c);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

export const dateStr = (v: unknown): string | null => {
  if (v == null) return null;
  if (v instanceof Date) {
    // pg returns DATE columns as local-midnight Dates unless a type parser is set.
    const y = v.getFullYear();
    return `${y}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
  }
  return String(v).slice(0, 10);
};

export const tsStr = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

