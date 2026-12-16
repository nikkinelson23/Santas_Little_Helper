/**
 * vCard 3.0 builder for the owner's public contact card.
 *
 * 3.0 is the version both iPhone Contacts and Android (Google Contacts,
 * Samsung Contacts) import without prompting about format. Lines end in CRLF,
 * text values are escaped, and long lines are folded at 75 octets (RFC 2426).
 */
export interface VCardInput {
  fullName: string;
  organization?: string;
  title?: string;
  phone?: string;
  email?: string;
  website?: string;
  /** Link to the favorite-things form, labelled "<first name>'s Little Helper". */
  helperUrl?: string;
  note?: string;
}

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, (m) => `\\${m}`);

function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = "", curLen = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (curLen + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; curLen = 0; }
    cur += ch; curLen += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first: parts[0] ?? "", last: "" };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

/** Make sure a link opens in a browser even if typed without https://. */
export function normalizeUrl(u: string | undefined): string {
  const s = (u ?? "").trim();
  if (!s) return "";
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

export function buildVCard(c: VCardInput): string {
  const name = c.fullName.trim() || c.organization?.trim() || "Contact";
  const { first, last } = splitName(c.fullName);
  const lines = ["BEGIN:VCARD", "VERSION:3.0", `N:${esc(last)};${esc(first)};;;`, `FN:${esc(name)}`];
  if (c.organization?.trim()) lines.push(`ORG:${esc(c.organization.trim())}`);
  if (c.title?.trim()) lines.push(`TITLE:${esc(c.title.trim())}`);
  if (c.phone?.trim()) lines.push(`TEL;TYPE=CELL,VOICE:${esc(c.phone.trim())}`);
  if (c.email?.trim()) lines.push(`EMAIL;TYPE=INTERNET:${esc(c.email.trim())}`);
  const website = normalizeUrl(c.website);
  if (website) lines.push(`item1.URL:${esc(website)}`, "item1.X-ABLabel:Website");
  const helper = normalizeUrl(c.helperUrl);
  if (helper) lines.push(`item2.URL:${esc(helper)}`, `item2.X-ABLabel:${esc(`${first || "My"}'s Little Helper`)}`);
  if (c.note?.trim()) lines.push(`NOTE:${esc(c.note.trim())}`);
  lines.push("END:VCARD");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** A filename like "Nikki-Nelson.vcf". */
export function vcardFilename(fullName: string): string {
  const base = fullName.trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "contact";
  return `${base}.vcf`;
}
