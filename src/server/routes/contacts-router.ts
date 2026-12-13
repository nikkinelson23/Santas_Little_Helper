// The Nice List API: people, offices, their details, history, groups, tags,
// custom fields and search. Built by buildContactsRouter() so tests can supply
// their own auth middleware; production mounts `contacts` from ./contacts.ts.
//
// Every query runs through the signed-in user's Supabase client
// (c.var.supabase), so Postgres row-level security decides what they can see
// or change. Never use the admin client here.
import { HTTPException } from "hono/http-exception";
import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import type { SupabaseClient, PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";
import * as s from "../../lib/contacts/schemas";

type Env = { Variables: { supabase: SupabaseClient } & Record<string, unknown> };
type Method = "get" | "post" | "patch" | "put" | "delete";

const idParam = z.uuid();

export class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 500, message: string, public details?: unknown) {
    super(message);
  }
}

function fromPg(err: PostgrestError | null): never | void {
  if (!err) return;
  switch (err.code) {
    case "PGRST116": throw new HttpError(404, "Not found");
    case "42501": throw new HttpError(403, "You don't have access to that record");
    case "23505": throw new HttpError(409, "That already exists", err.details);
    case "23503": throw new HttpError(404, "A linked record was not found", err.details);
    case "23502":
    case "23514":
    case "22023":
    case "22007":
    case "22P02": throw new HttpError(400, err.message, err.details);
    default: throw new HttpError(500, "Database error", { code: err.code });
  }
}

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let json: unknown;
  try { json = await c.req.json(); } catch { throw new HttpError(400, "Send a JSON body"); }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new HttpError(400, "Check the highlighted fields", z.flattenError(parsed.error));
  return parsed.data;
}

function id(c: Context, name = "id"): string {
  const parsed = idParam.safeParse(c.req.param(name));
  if (!parsed.success) throw new HttpError(404, "Not found");
  return parsed.data;
}

type Subject = { person_id: string } | { organization_id: string };

// Resolve category slugs ("coffee_drinks") to ids; ids pass through.
async function categoryIds(db: SupabaseClient, refs: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const slugs = refs.filter((r) => !idParam.safeParse(r).success);
  refs.filter((r) => idParam.safeParse(r).success).forEach((r) => map.set(r, r));
  if (slugs.length) {
    const { data, error } = await db.from("preference_categories").select("id, slug, account_id").in("slug", slugs);
    fromPg(error);
    // An account's own category wins over a built-in one with the same slug.
    for (const row of (data ?? []).sort((a, b) => (a.account_id ? 1 : 0) - (b.account_id ? 1 : 0))) map.set(row.slug, row.id);
    const missing = slugs.filter((x) => !map.has(x));
    if (missing.length) throw new HttpError(400, `Unknown preference category: ${missing.join(", ")}`);
  }
  return map;
}

async function addTags(db: SupabaseClient, subject: Subject, names: string[]) {
  if (!names.length) return;
  const unique = [...new Set(names.map((n) => n.trim()))];
  const { data: existing, error } = await db.from("tags").select("id, name").in("name", unique);
  fromPg(error);
  const have = new Map((existing ?? []).map((t) => [String(t.name).toLowerCase(), t.id as string]));
  const toCreate = unique.filter((n) => !have.has(n.toLowerCase()));
  if (toCreate.length) {
    const { data: created, error: e2 } = await db.from("tags").insert(toCreate.map((name) => ({ name }))).select("id, name");
    fromPg(e2);
    (created ?? []).forEach((t) => have.set(String(t.name).toLowerCase(), t.id));
  }
  const rows = unique.map((n) => ({ tag_id: have.get(n.toLowerCase())!, ...subject }));
  const { error: e3 } = await db.from("taggings").upsert(rows, { ignoreDuplicates: true });
  fromPg(e3);
}

// Writes the optional nested details of a new or existing profile.
async function writeDetails(
  db: SupabaseClient,
  subject: Subject,
  input: {
    contact_methods?: z.infer<typeof s.contactMethodInput>[];
    preferences?: z.infer<typeof s.preferenceInput>[];
    important_dates?: z.infer<typeof s.importantDateInput>[];
    organizations?: z.infer<typeof s.affiliationInput>[];
    group_ids?: string[];
    tags?: string[];
    custom_fields?: z.infer<typeof s.customValueInput>[];
  },
) {
  const ins = async (table: string, rows: object[]) => {
    if (!rows.length) return;
    // defaultToNull: false lets rows that leave out a field get the column default.
    const { error } = await db.from(table).insert(rows, { defaultToNull: false });
    fromPg(error);
  };
  await ins("contact_methods", (input.contact_methods ?? []).map((m) => ({ ...m, ...subject })));
  if (input.preferences?.length) {
    const cats = await categoryIds(db, input.preferences.map((p) => p.category));
    await ins("preferences", input.preferences.map(({ category, ...p }) => ({ ...p, category_id: cats.get(category), ...subject })));
  }
  await ins("important_dates", (input.important_dates ?? []).map((d) => ({ ...d, ...subject })));
  if ("person_id" in subject) {
    await ins("affiliations", (input.organizations ?? []).map((a) => ({ ...a, person_id: subject.person_id })));
  }
  await ins("contact_group_members", (input.group_ids ?? []).map((group_id) => ({ group_id, ...subject })));
  await ins("custom_field_values", (input.custom_fields ?? []).map((v) => ({ ...v, ...subject })));
  await addTags(db, subject, input.tags ?? []);
}

function archiveField<T extends { archived?: boolean }>(input: T) {
  const { archived, ...rest } = input;
  return archived === undefined ? rest : { ...rest, archived_at: archived ? new Date().toISOString() : null };
}

const LIST_PERSON = "id, display_name, first_name, last_name, nickname, photo_path, job_title, company_name, preferred_contact_method, last_contacted_at, visibility, archived_at, updated_at";
const LIST_ORG = "id, name, kind, city, region, photo_path, size_band, parent_org_id, visibility, archived_at, updated_at";

const AnyJson = z.any();
const ErrorBody = z.object({ error: z.string(), details: z.unknown().optional() });
const json = (schema: z.ZodType, description = "OK") => ({ description, content: { "application/json": { schema } } });

export function buildContactsRouter(auth: MiddlewareHandler<any>) {
  const app = new OpenAPIHono<Env>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "Check the highlighted fields", details: z.flattenError(result.error as z.ZodError) }, 400);
    },
  });
  const db = (c: Context<Env>) => {
    const client = c.get("supabase");
    if (!client) throw new HttpError(401, "Sign in first");
    return client;
  };
  // Registers a documented, signed-in-only route. `/people/:id` style paths
  // are converted to OpenAPI `{id}` form.
  const route = (
    method: Method, path: string, tag: string, summary: string,
    opts: { body?: z.ZodType; query?: z.ZodObject } = {},
    handler: (c: Context<Env>) => Promise<Response>,
  ) => {
    const params = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]);
    const config = createRoute({
      middleware: [auth] as const,
      method,
      path: path.replace(/:(\w+)/g, "{$1}"),
      tags: [tag],
      summary,
      request: {
        ...(params.length ? { params: z.object(Object.fromEntries(params.map((p) => [p, z.string()]))) } : {}),
        ...(opts.query ? { query: opts.query } : {}),
        ...(opts.body ? { body: { required: true, content: { "application/json": { schema: opts.body } } } } : {}),
      },
      responses: { 200: json(AnyJson), 201: json(AnyJson, "Created"), 400: json(ErrorBody, "Invalid input"), 403: json(ErrorBody, "Forbidden"), 404: json(ErrorBody, "Not found"), 409: json(ErrorBody, "Conflict") },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.openapi(config as any, handler as any);
  };

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, details: err.details }, err.status);
    // Auth middleware (requireUser) throws Hono HTTPExceptions: keep their 401/403 instead of a 500.
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    console.error("contacts route error", err);
    return c.json({ error: "Something went wrong" }, 500);
  });

  // ---- Search -------------------------------------------------------------
  route("get", "/search", "Nice List: search", "Get /search", {}, async (c) => {
    const parsed = s.searchQuery.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, "Type something to search for");
    const q = parsed.data;
    const { data, error } = await db(c).rpc("search_nice_list", {
      q: q.q,
      entity_types: q.type ? [q.type] : ["person", "organization"],
      group_id: q.group ?? null,
      tag_id: q.tag ?? null,
      include_archived: q.archived === "true",
      max_results: q.limit ?? 25,
    });
    fromPg(error);
    return c.json({ results: data ?? [] });
  });

  // ---- People -------------------------------------------------------------
  route("get", "/people", "Nice List: people", "Get /people", {}, async (c) => {
    const { group, tag, archived, organization } = c.req.query();
    let query = db(c).from("people").select(LIST_PERSON).order("last_name", { nullsFirst: false }).order("first_name").limit(1000);
    query = archived === "true" ? query.not("archived_at", "is", null) : query.is("archived_at", null);
    const filterIds = async (table: string, col: string, value?: string) => {
      if (!value || !idParam.safeParse(value).success) return null;
      const { data, error } = await db(c).from(table).select("person_id").eq(col, value).not("person_id", "is", null);
      fromPg(error);
      return (data ?? []).map((r) => r.person_id as string);
    };
    for (const ids of [
      await filterIds("contact_group_members", "group_id", group),
      await filterIds("taggings", "tag_id", tag),
      await filterIds("affiliations", "organization_id", organization),
    ]) if (ids) query = query.in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
    const { data, error } = await query;
    fromPg(error);
    return c.json({ people: data ?? [] });
  });

  route("post", "/people", "Nice List: people", "Create /people", {}, async (c) => {
    const input = await body(c, s.createPersonInput);
    const { contact_methods, preferences, important_dates, organizations, group_ids, tags, custom_fields, ...fields } = input;
    const client = db(c);
    const { data, error } = await client.from("people").insert(fields).select("id").single();
    fromPg(error);
    try {
      await writeDetails(client, { person_id: data!.id }, { contact_methods, preferences, important_dates, organizations, group_ids, tags, custom_fields });
    } catch (e) {
      await client.from("people").delete().eq("id", data!.id); // don't leave half a profile behind
      throw e;
    }
    const { data: profile, error: e2 } = await client.rpc("person_profile", { p_person_id: data!.id });
    fromPg(e2);
    return c.json({ person: profile }, 201);
  });

  route("get", "/people/:id", "Nice List: people", "Get /people/:id", {}, async (c) => {
    const { data, error } = await db(c).rpc("person_profile", { p_person_id: id(c) });
    fromPg(error);
    if (!data) throw new HttpError(404, "Not found");
    return c.json({ person: data });
  });

  route("patch", "/people/:id", "Nice List: people", "Update /people/:id", {}, async (c) => {
    const input = archiveField(await body(c, s.updatePersonInput));
    const { data, error } = await db(c).from("people").update(input).eq("id", id(c)).select("id");
    fromPg(error);
    if (!data?.length) throw new HttpError(404, "Not found");
    const { data: profile } = await db(c).rpc("person_profile", { p_person_id: data[0].id });
    return c.json({ person: profile });
  });

  // Archive by default; ?permanent=true deletes the profile and everything on it.
  route("delete", "/people/:id", "Nice List: people", "Delete /people/:id", {}, async (c) => {
    const permanent = c.req.query("permanent") === "true";
    const q = permanent
      ? db(c).from("people").delete().eq("id", id(c)).select("id")
      : db(c).from("people").update({ archived_at: new Date().toISOString() }).eq("id", id(c)).select("id");
    const { data, error } = await q;
    fromPg(error);
    if (!data?.length) throw new HttpError(404, "Not found");
    return c.json({ ok: true, permanent });
  });

  // ---- Organizations --------------------------------------------------------
  route("get", "/organizations", "Nice List: offices", "Get /organizations", {}, async (c) => {
    const { archived, kind } = c.req.query();
    let query = db(c).from("organizations").select(LIST_ORG).order("name").limit(1000);
    query = archived === "true" ? query.not("archived_at", "is", null) : query.is("archived_at", null);
    if (kind && s.organizationKind.safeParse(kind).success) query = query.eq("kind", kind);
    const { data, error } = await query;
    fromPg(error);
    return c.json({ organizations: data ?? [] });
  });

  route("post", "/organizations", "Nice List: offices", "Create /organizations", {}, async (c) => {
    const input = await body(c, s.createOrganizationInput);
    const { contact_methods, preferences, important_dates, group_ids, tags, custom_fields, ...fields } = input;
    const client = db(c);
    const { data, error } = await client.from("organizations").insert(fields).select("id").single();
    fromPg(error);
    try {
      await writeDetails(client, { organization_id: data!.id }, { contact_methods, preferences, important_dates, group_ids, tags, custom_fields });
    } catch (e) {
      await client.from("organizations").delete().eq("id", data!.id);
      throw e;
    }
    const { data: profile, error: e2 } = await client.rpc("organization_profile", { p_org_id: data!.id });
    fromPg(e2);
    return c.json({ organization: profile }, 201);
  });

  route("get", "/organizations/:id", "Nice List: offices", "Get /organizations/:id", {}, async (c) => {
    const { data, error } = await db(c).rpc("organization_profile", { p_org_id: id(c) });
    fromPg(error);
    if (!data) throw new HttpError(404, "Not found");
    return c.json({ organization: data });
  });

  route("patch", "/organizations/:id", "Nice List: offices", "Update /organizations/:id", {}, async (c) => {
    const input = archiveField(await body(c, s.updateOrganizationInput));
    const { data, error } = await db(c).from("organizations").update(input).eq("id", id(c)).select("id");
    fromPg(error);
    if (!data?.length) throw new HttpError(404, "Not found");
    const { data: profile } = await db(c).rpc("organization_profile", { p_org_id: data[0].id });
    return c.json({ organization: profile });
  });

  route("delete", "/organizations/:id", "Nice List: offices", "Delete /organizations/:id", {}, async (c) => {
    const permanent = c.req.query("permanent") === "true";
    const q = permanent
      ? db(c).from("organizations").delete().eq("id", id(c)).select("id")
      : db(c).from("organizations").update({ archived_at: new Date().toISOString() }).eq("id", id(c)).select("id");
    const { data, error } = await q;
    fromPg(error);
    if (!data?.length) throw new HttpError(404, "Not found");
    return c.json({ ok: true, permanent });
  });

  // Link a person to an office (or update the link), and unlink.
  route("post", "/people/:id/organizations", "Nice List: offices", "Create /people/:id/organizations", {}, async (c) => {
    const input = await body(c, s.affiliationInput);
    const { data, error } = await db(c).from("affiliations").insert({ ...input, person_id: id(c) }).select().single();
    fromPg(error);
    return c.json({ affiliation: data }, 201);
  });
  route("patch", "/affiliations/:id", "Nice List: people", "Update /affiliations/:id", {}, async (c) => {
    const input = await body(c, s.affiliationInput.omit({ organization_id: true }).partial());
    const { data, error } = await db(c).from("affiliations").update(input).eq("id", id(c)).select();
    fromPg(error);
    if (!data?.length) throw new HttpError(404, "Not found");
    return c.json({ affiliation: data[0] });
  });
  route("delete", "/affiliations/:id", "Nice List: people", "Delete /affiliations/:id", {}, async (c) => {
    const { data, error } = await db(c).from("affiliations").delete().eq("id", id(c)).select("id");
    fromPg(error);
    if (!data?.length) throw new HttpError(404, "Not found");
    return c.json({ ok: true });
  });

  // ---- Details on a person or office ---------------------------------------
  // /people/:id/preferences, /organizations/:id/contact-methods, ...
  // plus PATCH and DELETE on /preferences/:id, /contact-methods/:id, /dates/:id
  const details = [
    { path: "contact-methods", table: "contact_methods", schema: s.contactMethodInput, patch: s.contactMethodBase.partial().strict() },
    { path: "preferences", table: "preferences", schema: s.preferenceInput, patch: s.preferenceInput.partial().strict() },
    // Day/month combinations are re-checked by the database on update.
    { path: "dates", table: "important_dates", schema: s.importantDateInput, patch: s.importantDateBase.partial().strict() },
  ] as const;

  for (const d of details) {
    for (const parent of ["people", "organizations"] as const) {
      const key = parent === "people" ? "person_id" : "organization_id";
      route("post", `/${parent}/:id/${d.path}`, "Nice List: people", `Create /${parent}/:id/${d.path}`, {}, async (c) => {
        const input = (await body(c, d.schema)) as Record<string, unknown>;
        let row: Record<string, unknown> = { ...input, [key]: id(c) };
        if (d.table === "preferences") {
          const { category, ...rest } = row as { category: string };
          row = { ...rest, category_id: (await categoryIds(db(c), [category])).get(category) };
        }
        const { data, error } = await db(c).from(d.table).insert(row).select().single();
        fromPg(error);
        return c.json({ item: data }, 201);
      });
    }
    route("patch", `/${d.path}/:id`, "Nice List: people", `Update /${d.path}/:id`, {}, async (c) => {
      let row: Record<string, unknown> = await body(c, d.patch);
      if (!Object.keys(row).length) throw new HttpError(400, "Nothing to update");
      if (d.table === "preferences" && typeof row.category === "string") {
        const { category, ...rest } = row as { category: string };
        row = { ...rest, category_id: (await categoryIds(db(c), [category])).get(category) };
      }
      const { data, error } = await db(c).from(d.table).update(row).eq("id", id(c)).select();
      fromPg(error);
      if (!data?.length) throw new HttpError(404, "Not found");
      return c.json({ item: data[0] });
    });
    route("delete", `/${d.path}/:id`, "Nice List: people", `Delete /${d.path}/:id`, {}, async (c) => {
      const { data, error } = await db(c).from(d.table).delete().eq("id", id(c)).select("id");
      fromPg(error);
      if (!data?.length) throw new HttpError(404, "Not found");
      return c.json({ ok: true });
    });
  }

  // Custom field values: PUT sets (or replaces) a value, DELETE clears it.
  for (const parent of ["people", "organizations"] as const) {
    const key = parent === "people" ? "person_id" : "organization_id";
    route("put", `/${parent}/:id/custom-fields/:definitionId`, "Nice List: labels", `Replace /${parent}/:id/custom-fields/:definitionId`, {}, async (c) => {
      const { value } = await body(c, s.customValueInput.pick({ value: true }));
      const subjectId = id(c);
      const definition_id = id(c, "definitionId");
      const client = db(c);
      await client.from("custom_field_values").delete().eq("definition_id", definition_id).eq(key, subjectId);
      const { data, error } = await client.from("custom_field_values").insert({ definition_id, [key]: subjectId, value }).select().single();
      fromPg(error);
      return c.json({ item: data });
    });
    route("delete", `/${parent}/:id/custom-fields/:definitionId`, "Nice List: labels", `Delete /${parent}/:id/custom-fields/:definitionId`, {}, async (c) => {
      const { error } = await db(c).from("custom_field_values").delete()
        .eq("definition_id", id(c, "definitionId")).eq(key, id(c));
      fromPg(error);
      return c.json({ ok: true });
    });
    // Replace the set of tags on a profile.
    route("put", `/${parent}/:id/tags`, "Nice List: labels", `Replace /${parent}/:id/tags`, {}, async (c) => {
      const { tags } = await body(c, z.object({ tags: z.array(z.string().trim().min(1).max(40)).max(50) }));
      const subjectId = id(c);
      const client = db(c);
      const { error } = await client.from("taggings").delete().eq(key, subjectId);
      fromPg(error);
      await addTags(client, { [key]: subjectId } as Subject, tags);
      return c.json({ ok: true });
    });
    // Replace the set of groups (categories) on a profile.
    route("put", `/${parent}/:id/groups`, "Nice List: labels", `Replace /${parent}/:id/groups`, {}, async (c) => {
      const { group_ids } = await body(c, z.object({ group_ids: z.array(z.uuid()).max(50) }));
      const subjectId = id(c);
      const client = db(c);
      const { error } = await client.from("contact_group_members").delete().eq(key, subjectId);
      fromPg(error);
      if (group_ids.length) {
        const { error: e2 } = await client.from("contact_group_members").insert(group_ids.map((group_id) => ({ group_id, [key]: subjectId })));
        fromPg(e2);
      }
      return c.json({ ok: true });
    });
  }

  // ---- Interactions (conversation and visit history, planned visits) -------
  route("get", "/interactions", "Nice List: history", "Get /interactions", {}, async (c) => {
    const { person, organization, status, kind } = c.req.query();
    const sel = "id, kind, status, occurred_at, duration_min, location, summary, body, source, visibility, interaction_participants(person_id, organization_id)";
    let query = db(c).from("interactions").select(sel).order("occurred_at", { ascending: status === "planned" }).limit(200);
    if (status && s.interactionStatus.safeParse(status).success) query = query.eq("status", status);
    if (kind && s.interactionKind.safeParse(kind).success) query = query.eq("kind", kind);
    if (person || organization) {
      const col = person ? "person_id" : "organization_id";
      const val = person ?? organization;
      if (!idParam.safeParse(val).success) throw new HttpError(400, "Invalid id");
      const { data: links, error } = await db(c).from("interaction_participants").select("interaction_id").eq(col, val!);
      fromPg(error);
      query = query.in("id", (links ?? []).map((l) => l.interaction_id).concat("00000000-0000-0000-0000-000000000000"));
    }
    const { data, error } = await query;
    fromPg(error);
    return c.json({ interactions: data ?? [] });
  });

  route("post", "/interactions", "Nice List: history", "Create /interactions", {}, async (c) => {
    const { person_ids = [], organization_ids = [], ...fields } = await body(c, s.createInteractionInput);
    const client = db(c);
    const { data, error } = await client.from("interactions").insert(fields).select().single();
    fromPg(error);
    const rows = [
      ...[...new Set(person_ids)].map((person_id) => ({ interaction_id: data!.id, person_id })),
      ...[...new Set(organization_ids)].map((organization_id) => ({ interaction_id: data!.id, organization_id })),
    ];
    const { error: e2 } = await client.from("interaction_participants").insert(rows);
    if (e2) {
      await client.from("interactions").delete().eq("id", data!.id);
      fromPg(e2);
    }
    return c.json({ interaction: { ...data, person_ids, organization_ids } }, 201);
  });

  route("patch", "/interactions/:id", "Nice List: history", "Update /interactions/:id", {}, async (c) => {
    const { person_ids, organization_ids, ...fields } = await body(c, s.interactionInput);
    const interactionId = id(c);
    const client = db(c);
    if (Object.keys(fields).length) {
      const { data, error } = await client.from("interactions").update(fields).eq("id", interactionId).select("id");
      fromPg(error);
      if (!data?.length) throw new HttpError(404, "Not found");
    }
    if (person_ids || organization_ids) {
      if (person_ids) {
        await client.from("interaction_participants").delete().eq("interaction_id", interactionId).not("person_id", "is", null);
        if (person_ids.length) fromPg((await client.from("interaction_participants").insert(person_ids.map((person_id) => ({ interaction_id: interactionId, person_id })))).error);
      }
      if (organization_ids) {
        await client.from("interaction_participants").delete().eq("interaction_id", interactionId).not("organization_id", "is", null);
        if (organization_ids.length) fromPg((await client.from("interaction_participants").insert(organization_ids.map((organization_id) => ({ interaction_id: interactionId, organization_id })))).error);
      }
    }
    return c.json({ ok: true });
  });

  route("delete", "/interactions/:id", "Nice List: history", "Delete /interactions/:id", {}, async (c) => {
    const { data, error } = await db(c).from("interactions").delete().eq("id", id(c)).select("id");
    fromPg(error);
    if (!data?.length) throw new HttpError(404, "Not found");
    return c.json({ ok: true });
  });

  // ---- Groups, tags, custom field definitions, preference categories --------
  const labels = [
    { path: "groups", table: "contact_groups", schema: s.groupInput, order: "sort_order" },
    { path: "tags", table: "tags", schema: s.tagInput, order: "name" },
    { path: "custom-fields", table: "custom_field_definitions", schema: s.customFieldDefinitionInput, order: "sort_order" },
  ] as const;
  for (const l of labels) {
    route("get", `/${l.path}`, "Nice List: people", `Get /${l.path}`, {}, async (c) => {
      const { data, error } = await db(c).from(l.table).select("*").order(l.order).order("name");
      fromPg(error);
      return c.json({ items: data ?? [] });
    });
    route("post", `/${l.path}`, "Nice List: people", `Create /${l.path}`, {}, async (c) => {
      const input = (await body(c, l.schema)) as Record<string, unknown>;
      const { data, error } = await db(c).from(l.table).insert(input).select().single();
      fromPg(error);
      return c.json({ item: data }, 201);
    });
    route("patch", `/${l.path}/:id`, "Nice List: people", `Update /${l.path}/:id`, {}, async (c) => {
      const raw = await c.req.json().catch(() => ({}));
      const allowed = l.path === "custom-fields" ? ["name", "options", "is_sensitive", "sort_order", "archived"] : ["name", "color", "icon", "sort_order"];
      const row: Record<string, unknown> = Object.fromEntries(Object.entries(raw as object).filter(([k]) => allowed.includes(k)));
      if ("archived" in row) { row.archived_at = row.archived ? new Date().toISOString() : null; delete row.archived; }
      if (!Object.keys(row).length) throw new HttpError(400, "Nothing to update");
      const { data, error } = await db(c).from(l.table).update(row).eq("id", id(c)).select();
      fromPg(error);
      if (!data?.length) throw new HttpError(404, "Not found");
      return c.json({ item: data[0] });
    });
    route("delete", `/${l.path}/:id`, "Nice List: people", `Delete /${l.path}/:id`, {}, async (c) => {
      const { data, error } = await db(c).from(l.table).delete().eq("id", id(c)).select("id");
      fromPg(error);
      if (!data?.length) throw new HttpError(404, l.path === "groups" ? "Not found (built-in groups can't be deleted)" : "Not found");
      return c.json({ ok: true });
    });
  }

  route("get", "/preference-categories", "Nice List: labels", "Get /preference-categories", {}, async (c) => {
    const { data, error } = await db(c).from("preference_categories").select("id, slug, name, icon, applies_to, is_sensitive, sort_order, account_id").order("sort_order");
    fromPg(error);
    return c.json({ items: data ?? [] });
  });

  return app;
}

