/**
 * Invitation tokens. SERVER ONLY: never import from a client component.
 *
 * - 32 random bytes (256 bits), base64url: unguessable, URL-safe, 43 chars.
 * - The database stores SHA-256(token) for lookup, so a leaked database row
 *   cannot be turned back into a working link.
 * - The owner can re-open the QR code later, so the token is also stored
 *   encrypted (AES-256-GCM) with SHARE_TOKEN_KEY from the server's secret
 *   store. Only the authenticated owner route ever decrypts it.
 * - Respondent IPs are kept only as a keyed HMAC for rate limiting and abuse
 *   review, never in the clear.
 */
import { publicEnv } from "@/lib/env.public";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const TOKEN_BYTES = 32;
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Reject obviously malformed tokens before touching the database. */
export function isWellFormedToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

function key(): Buffer {
  const raw = process.env.SHARE_TOKEN_KEY;
  if (!raw) throw new Error("SHARE_TOKEN_KEY is not set");
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("SHARE_TOKEN_KEY must be 32 bytes, base64-encoded");
  return k;
}

/** Returns "iv.tag.ciphertext", each base64url. */
export function encryptToken(token: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(token, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString("base64url")).join(".");
}

export function decryptToken(sealed: string): string {
  const [iv, tag, ct] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

export function hashIp(ip: string): string {
  const secret = process.env.IP_HASH_SECRET;
  if (!secret) throw new Error("IP_HASH_SECRET is not set");
  return createHmac("sha256", secret).update(ip).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

export function shareUrl(token: string): string {
  const base = publicEnv.siteUrl;
  return `${base.replace(/\/$/, "")}/f/${token}`;
}
