/**
 * Share-form question catalog.
 *
 * Every question is optional for the respondent. The owner chooses which
 * questions appear on each invite; the server only accepts answers for the
 * questions enabled on that invite.
 */
import { z } from "zod";

export type QuestionKind = "text" | "longtext" | "birthday" | "color" | "contact";

/** Where an approved answer lands in the contact model. */
export type QuestionTarget =
  | { type: "person_name" }
  | { type: "organization_name" }
  | { type: "important_date"; kind: "birthday" }
  /** people.preferred_contact_method + contact_methods (phone, email). */
  | { type: "contact" }
  /** category = The Nice List preference_categories.slug; marker = preferences.details (must match app.share_question_map()). */
  | { type: "preference"; category: string; marker?: string };

export interface QuestionDef {
  key: QuestionKey;
  label: string;
  /** Friendly helper line shown under the label. */
  hint: string;
  placeholder: string;
  kind: QuestionKind;
  maxLength: number;
  target: QuestionTarget;
  /** On by default for a new invite. */
  defaultOn: boolean;
}

export const QUESTION_KEYS = [
  "name",
  "business",
  "birthday",
  "contact",
  "drink",
  "snack",
  "restaurant",
  "dessert",
  "color",
  "hobbies",
  "sports_team",
  "dietary",
  "brighten",
  "anything_else",
] as const;
export type QuestionKey = (typeof QUESTION_KEYS)[number];

export const QUESTIONS: readonly QuestionDef[] = [
  { key: "name", label: "What should I call you?", hint: "First and last name, plus a nickname if you go by one.", placeholder: "Priya Raman", kind: "text", maxLength: 120, target: { type: "person_name" }, defaultOn: true },
  { key: "business", label: "Where do you work?", hint: "Your business or office.", placeholder: "Brightwater Dental, Northgate office", kind: "text", maxLength: 160, target: { type: "organization_name" }, defaultOn: true },
  { key: "birthday", label: "When's your birthday?", hint: "Month and day are plenty. The year is completely optional.", placeholder: "", kind: "birthday", maxLength: 10, target: { type: "important_date", kind: "birthday" }, defaultOn: true },
  { key: "contact", label: "How do you like to be contacted?", hint: "Optional. Pick what works best and add a number or email if you like.", placeholder: "", kind: "contact", maxLength: 300, target: { type: "contact" }, defaultOn: true },
  { key: "drink", label: "Your go-to coffee or drink order", hint: "Be as specific as you like.", placeholder: "Oat-milk latte, extra hot", kind: "text", maxLength: 200, target: { type: "preference", category: "coffee_drinks" }, defaultOn: true },
  { key: "snack", label: "Favorite snack", hint: "Sweet, salty, or both.", placeholder: "Salted dark chocolate almonds", kind: "text", maxLength: 200, target: { type: "preference", category: "snacks_desserts", marker: "Favorite snack" }, defaultOn: true },
  { key: "restaurant", label: "Favorite restaurant", hint: "Local spot, chain, or a cuisine you love.", placeholder: "Any good Thai place", kind: "text", maxLength: 200, target: { type: "preference", category: "restaurants" }, defaultOn: true },
  { key: "dessert", label: "Favorite dessert", hint: "", placeholder: "Lemon bars", kind: "text", maxLength: 200, target: { type: "preference", category: "snacks_desserts", marker: "Favorite dessert" }, defaultOn: true },
  { key: "color", label: "Favorite color", hint: "", placeholder: "Sage green", kind: "color", maxLength: 60, target: { type: "preference", category: "colors" }, defaultOn: true },
  { key: "hobbies", label: "Hobbies and interests", hint: "What do you love doing when you're off the clock?", placeholder: "Trail running, pottery, true-crime podcasts", kind: "longtext", maxLength: 600, target: { type: "preference", category: "hobbies" }, defaultOn: true },
  { key: "sports_team", label: "Favorite sports team", hint: "", placeholder: "Seattle Storm", kind: "text", maxLength: 120, target: { type: "preference", category: "sports_teams" }, defaultOn: true },
  { key: "dietary", label: "Dietary restrictions or allergies", hint: "So any treats I bring are ones you can enjoy.", placeholder: "Vegetarian, allergic to tree nuts", kind: "longtext", maxLength: 400, target: { type: "preference", category: "dietary", marker: "Dietary needs or allergies" }, defaultOn: true },
  { key: "brighten", label: "Little things that brighten your day", hint: "A handwritten note? Fresh flowers? A really good pen?", placeholder: "Handwritten notes and sunflowers", kind: "longtext", maxLength: 600, target: { type: "preference", category: "other", marker: "Little things that brighten their day" }, defaultOn: true },
  { key: "anything_else", label: "Anything else you'd like me to remember?", hint: "", placeholder: "", kind: "longtext", maxLength: 1000, target: { type: "preference", category: "other", marker: "Something they asked me to remember" }, defaultOn: true },
];

export const QUESTION_BY_KEY: Record<QuestionKey, QuestionDef> = Object.fromEntries(
  QUESTIONS.map((q) => [q.key, q]),
) as Record<QuestionKey, QuestionDef>;

export const DEFAULT_HEADING = "Help me remember your favorite things!";
export const DEFAULT_INTRO =
  "I love being able to surprise the people I work with. Share as much or as little as you like. Every question is optional.";

/** Preferred contact method choices, in display order. */
export const CONTACT_METHODS = [
  { value: "text", label: "Text" },
  { value: "call", label: "Call" },
  { value: "call_text", label: "Call or text" },
  { value: "email", label: "Email" },
  { value: "no_preference", label: "No preference" },
] as const;
export type ContactMethod = (typeof CONTACT_METHODS)[number]["value"];
export const CONTACT_METHOD_LABEL: Record<string, string> = {
  ...Object.fromEntries(CONTACT_METHODS.map((m) => [m.value, m.label])),
  call_or_text: "Call or text", in_person: "In person", video: "Video", social: "Social",
};

/** Which fields to show for a chosen method (none chosen = both). */
export function contactFieldsFor(method: string | undefined | null): { phone: boolean; email: boolean } {
  if (method === "email") return { phone: false, email: true };
  if (method === "call" || method === "text" || method === "call_text") return { phone: true, email: false };
  return { phone: true, email: true };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Strip control characters and trim; keeps emoji and accents. */
export function cleanText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
}

export const birthdaySchema = z
  .object({
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
    year: z.number().int().min(1900).max(new Date().getFullYear()).optional(),
  })
  .refine(({ month, day, year }) => {
    const y = year ?? 2000; // leap year so Feb 29 is allowed without a year
    const d = new Date(Date.UTC(y, month - 1, day));
    return d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
  }, "That date doesn't exist");
export type Birthday = z.infer<typeof birthdaySchema>;

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const contactAnswerSchema = z
  .object({
    method: z.enum(CONTACT_METHODS.map((m) => m.value) as [ContactMethod, ...ContactMethod[]]).optional(),
    phone: z.string().max(60).transform(cleanText)
      .refine((v) => v === "" || (/^[0-9+().\-\s]+$/.test(v) && v.replace(/\D/g, "").length >= 7 && v.replace(/\D/g, "").length <= 15), "Check the phone number")
      .optional(),
    email: z.string().max(254).transform((v) => cleanText(v).toLowerCase())
      .refine((v) => v === "" || EMAIL_RE.test(v), "Check the email address")
      .optional(),
  })
  .strict()
  .transform((c) => {
    // Keep only the fields that fit the chosen method, and drop blanks.
    const show = contactFieldsFor(c.method);
    const out: { method?: ContactMethod; phone?: string; email?: string } = {};
    if (c.method) out.method = c.method;
    if (show.phone && c.phone) out.phone = c.phone;
    if (show.email && c.email) out.email = c.email;
    return out;
  });
export type ContactAnswer = z.infer<typeof contactAnswerSchema>;

export const inviteSettingsSchema = z.object({
  heading: z.string().max(120).transform(cleanText).default(DEFAULT_HEADING),
  intro: z.string().max(600).transform(cleanText).default(DEFAULT_INTRO),
  questions: z
    .array(z.enum(QUESTION_KEYS))
    .min(1, "Pick at least one question")
    .transform((keys) => QUESTION_KEYS.filter((k) => keys.includes(k))), // canonical order, deduped
});
export type InviteSettings = z.infer<typeof inviteSettingsSchema>;

/**
 * Build the answers schema for one invite. Unknown keys (questions that are
 * not on this invite) are rejected, not silently dropped, so a tampered
 * request fails loudly.
 */
export function answersSchemaFor(enabled: readonly QuestionKey[]) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const key of enabled) {
    const q = QUESTION_BY_KEY[key];
    shape[key] =
      q.kind === "birthday"
        ? birthdaySchema.optional()
        : q.kind === "contact"
        ? contactAnswerSchema.optional()
        : z
            .string()
            .max(q.maxLength * 2) // pre-clean allowance; enforced again below
            .transform(cleanText)
            .refine((s) => s.length <= q.maxLength, `Keep it under ${q.maxLength} characters`)
            .optional();
  }
  return z.object(shape).strict();
}
export type Answers = Partial<Record<Exclude<QuestionKey, "birthday" | "contact">, string>> & { birthday?: Birthday; contact?: ContactAnswer };

export const submissionBodySchema = z.object({
  answers: z.record(z.string(), z.unknown()),
  consent: z.literal(true, { error: "Please confirm you are happy to share this" }),
  /** Honeypot: real people never fill this hidden field. */
  website: z.string().max(0).optional(),
  turnstileToken: z.string().min(1).max(4096),
});

/** True when the respondent left everything blank. */
export function isEmptySubmission(a: Answers): boolean {
  return Object.values(a).every((v) => v === undefined || v === "" || (typeof v === "object" && v !== null && Object.keys(v).length === 0));
}

/** Split "Priya Raman (Pree)" or "Priya “Pree” Raman" into parts. */
export function parseName(raw: string | undefined): { first: string; last: string; nickname?: string } {
  if (!raw) return { first: "", last: "" };
  let s = cleanText(raw);
  let nickname: string | undefined;
  const nick = s.match(/[("“'‘]([^)"”'’]+)[)"”'’]/);
  if (nick) {
    nickname = nick[1].trim();
    s = s.replace(nick[0], " ");
  }
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "", nickname };
  if (parts.length === 1) return { first: parts[0], last: "", nickname };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1], nickname };
}

/** Which question a saved preference came from (inverse of the target map). */
export function questionForPreference(categorySlug: string, details: string | null | undefined): QuestionKey | null {
  const hits = QUESTIONS.filter((q) => q.target.type === "preference" && q.target.category === categorySlug);
  if (hits.length === 1 && !(hits[0].target as { marker?: string }).marker) return hits[0].key;
  return hits.find((q) => (q.target as { marker?: string }).marker === details)?.key ?? (hits.length === 1 ? hits[0].key : null);
}
