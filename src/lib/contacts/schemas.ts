// The Nice List: validation for contact and office profiles.
// Shared by the API and the UI forms. Every field except a name is optional,
// so profiles can start small and grow.
import { z } from "zod";

const text = (max = 200) => z.string().trim().max(max);
const optionalText = (max = 200) =>
  text(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();
const uuid = z.uuid();

export const visibility = z.enum(["private", "shared"]);
export const contactMethodPreference = z.enum([
  "call", "text", "call_or_text", "email", "in_person", "video", "social", "no_preference",
]);
export const organizationKind = z.enum(["office", "business", "school", "nonprofit", "club", "other"]);
export const officeSize = z.enum(["1-5", "6-15", "16-50", "51-200", "200+"]);
export const contactMethodKind = z.enum(["phone", "email", "website", "social", "other"]);
export const preferenceSentiment = z.enum(["likes", "dislikes", "avoid", "neutral"]);
export const factSource = z.enum(["manual", "voice", "share_form", "import", "ai_suggestion"]);
export const importantDateKind = z.enum([
  "birthday", "anniversary", "work_anniversary", "office_anniversary", "custom",
]);
export const interactionKind = z.enum([
  "conversation", "visit", "call", "meal", "event", "message", "delivery", "other",
]);
export const interactionStatus = z.enum(["planned", "completed", "cancelled"]);
export const customFieldType = z.enum([
  "text", "long_text", "number", "date", "boolean", "select", "multi_select", "url",
]);

// Business hours and best visit times: { mon: [{ open: "08:00", close: "17:00" }], ... }
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM");
const dayHours = z
  .array(z.object({ open: hhmm, close: hhmm }).refine((r) => r.open < r.close, "open must be before close"))
  .max(4);
export const weeklyHours = z
  .object({
    mon: dayHours, tue: dayHours, wed: dayHours, thu: dayHours,
    fri: dayHours, sat: dayHours, sun: dayHours,
  })
  .partial()
  .strict();

// ---------------------------------------------------------------------------
// Child records (can be sent nested when creating a profile)
// ---------------------------------------------------------------------------
export const contactMethodBase = z.object({
  kind: contactMethodKind,
  label: optionalText(60),
  value: text(320).min(1),
  is_primary: z.boolean().optional(),
});
export const contactMethodInput = contactMethodBase.superRefine((v, ctx) => {
    if (v.kind === "email" && !z.email().safeParse(v.value).success) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Enter a valid email" });
    }
    if (v.kind === "phone" && v.value.replace(/\D/g, "").length < 7) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Enter a valid phone number" });
    }
  });

export const preferenceInput = z.object({
  // Either a built-in category slug ("coffee_drinks") or a category id.
  category: z.string().trim().min(1).max(64),
  value: text(500).min(1),
  details: optionalText(1000),
  sentiment: preferenceSentiment.optional(),
  is_sensitive: z.boolean().optional(),
  source: factSource.optional(),
  source_ref: uuid.nullable().optional(),
});

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const importantDateBase = z.object({
  kind: importantDateKind,
  label: optionalText(120),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  year: z.number().int().min(1900).max(2200).nullable().optional(),
  recurs_yearly: z.boolean().optional(),
  remind_days_before: z.array(z.number().int().min(0).max(365)).max(5).optional(),
  notes: optionalText(1000),
});
export const importantDateInput = importantDateBase.superRefine((v, ctx) => {
    if (v.day > DAYS_IN_MONTH[v.month - 1]) {
      ctx.addIssue({ code: "custom", path: ["day"], message: "That day doesn't exist in that month" });
    }
    if (v.year != null && v.month === 2 && v.day === 29 && !isLeap(v.year)) {
      ctx.addIssue({ code: "custom", path: ["day"], message: `${v.year} isn't a leap year` });
    }
    if (v.kind === "custom" && !v.label) {
      ctx.addIssue({ code: "custom", path: ["label"], message: "Give this date a name" });
    }
  });

function isLeap(y: number) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export const affiliationInput = z.object({
  organization_id: uuid,
  role_title: optionalText(120),
  department: optionalText(120),
  is_primary: z.boolean().optional(),
  start_date: z.iso.date().nullable().optional(),
  end_date: z.iso.date().nullable().optional(),
  notes: optionalText(1000),
});

export const customValueInput = z.object({
  definition_id: uuid,
  value: z.union([z.string().max(5000), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)]),
});

const labelLinks = {
  group_ids: z.array(uuid).max(50).optional(),
  // Tag names; new ones are created on the fly.
  tags: z.array(text(40).min(1)).max(50).optional(),
  custom_fields: z.array(customValueInput).max(100).optional(),
};

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------
export const personFields = z.object({
  first_name: optionalText(80),
  last_name: optionalText(80),
  nickname: optionalText(80),
  pronouns: optionalText(40),
  photo_path: optionalText(500),
  company_name: optionalText(160),
  job_title: optionalText(160),
  preferred_contact_method: contactMethodPreference.nullable().optional(),
  preferred_contact_notes: optionalText(500),
  relationship_type: optionalText(80),
  how_met: optionalText(500),
  contact_cadence_days: z.number().int().min(1).max(3650).nullable().optional(),
  notes: optionalText(10000),
  visibility: visibility.optional(),
});

const hasName = (p: { first_name?: string | null; last_name?: string | null; nickname?: string | null }) =>
  Boolean(p.first_name || p.last_name || p.nickname);

export const createPersonInput = personFields
  .extend({
    contact_methods: z.array(contactMethodInput).max(20).optional(),
    preferences: z.array(preferenceInput).max(200).optional(),
    important_dates: z.array(importantDateInput).max(50).optional(),
    organizations: z.array(affiliationInput).max(20).optional(),
    ...labelLinks,
  })
  .refine(hasName, { message: "Add a first name, last name or nickname", path: ["first_name"] });

export const updatePersonInput = personFields
  .extend({ archived: z.boolean().optional() })
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");

// ---------------------------------------------------------------------------
// Organizations (offices and businesses)
// ---------------------------------------------------------------------------
export const organizationFields = z.object({
  name: text(160).min(1, "Add the business name"),
  kind: organizationKind.optional(),
  parent_org_id: uuid.nullable().optional(),
  photo_path: optionalText(500),
  website: optionalText(300),
  address_line1: optionalText(200),
  address_line2: optionalText(200),
  city: optionalText(120),
  region: optionalText(120),
  postal_code: optionalText(20),
  country: optionalText(60),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  time_zone: optionalText(64),
  business_hours: weeklyHours.nullable().optional(),
  business_hours_notes: optionalText(500),
  best_visit_times: weeklyHours.nullable().optional(),
  best_visit_notes: optionalText(500),
  size_band: officeSize.nullable().optional(),
  approx_headcount: z.number().int().min(1).max(100000).nullable().optional(),
  notes: optionalText(10000),
  visibility: visibility.optional(),
});

export const createOrganizationInput = organizationFields.extend({
  contact_methods: z.array(contactMethodInput).max(20).optional(),
  preferences: z.array(preferenceInput).max(200).optional(),
  important_dates: z.array(importantDateInput).max(50).optional(),
  ...labelLinks,
});

export const updateOrganizationInput = organizationFields
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");

// ---------------------------------------------------------------------------
// Interactions: conversation and visit history, planned visits
// ---------------------------------------------------------------------------
export const interactionInput = z
  .object({
    kind: interactionKind.optional(),
    status: interactionStatus.optional(),
    occurred_at: z.iso.datetime({ offset: true }).optional(),
    duration_min: z.number().int().min(1).max(1440).nullable().optional(),
    location: optionalText(300),
    summary: optionalText(300),
    body: optionalText(20000),
    source: factSource.optional(),
    source_ref: uuid.nullable().optional(),
    visibility: visibility.optional(),
    person_ids: z.array(uuid).max(100).optional(),
    organization_ids: z.array(uuid).max(20).optional(),
  });

export const createInteractionInput = interactionInput.refine(
  (v) => (v.person_ids?.length ?? 0) + (v.organization_ids?.length ?? 0) > 0,
  { message: "Pick at least one person or office", path: ["person_ids"] },
);

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------
export const groupInput = z.object({
  name: text(60).min(1),
  color: optionalText(20),
  icon: optionalText(40),
  sort_order: z.number().int().optional(),
});
export const tagInput = z.object({ name: text(40).min(1), color: optionalText(20) });
export const membersInput = z.object({
  person_ids: z.array(uuid).max(500).default([]),
  organization_ids: z.array(uuid).max(500).default([]),
});
export const customFieldDefinitionInput = z
  .object({
    applies_to: z.enum(["person", "organization"]),
    name: text(60).min(1),
    field_type: customFieldType.optional(),
    options: z.array(text(80).min(1)).max(50).optional(),
    is_sensitive: z.boolean().optional(),
    sort_order: z.number().int().optional(),
  })
  .refine(
    (d) => !["select", "multi_select"].includes(d.field_type ?? "") || (d.options?.length ?? 0) > 0,
    { message: "Add at least one choice", path: ["options"] },
  );

export const searchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  type: z.enum(["person", "organization"]).optional(),
  group: uuid.optional(),
  tag: uuid.optional(),
  archived: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreatePersonInput = z.infer<typeof createPersonInput>;
export type UpdatePersonInput = z.infer<typeof updatePersonInput>;
export type CreateOrganizationInput = z.infer<typeof createOrganizationInput>;
export type CreateInteractionInput = z.infer<typeof createInteractionInput>;
