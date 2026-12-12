import 'server-only'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { requireUser, type AppEnv } from '../context'

// Personal API keys for future integrations (CRMs, Zapier, scripts). Keys are
// shown once; only a SHA-256 hash is stored. Key-authenticated endpoints are
// a later phase (see docs/API.md); today keys can be created and revoked.
export const apiKeys = new OpenAPIHono<AppEnv>()

const Scope = z.enum(['read', 'write'])
const KeyOut = z.object({
  id: z.string().uuid(), name: z.string(), key_prefix: z.string(), scopes: z.array(z.string()),
  created_at: z.string(), last_used_at: z.string().nullable(), revoked_at: z.string().nullable(), expires_at: z.string().nullable(),
})

export async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

apiKeys.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'get', path: '/api-keys', tags: ['API keys'], summary: 'List API keys (owner only)',
    responses: { 200: { description: 'OK', content: { 'application/json': { schema: z.object({ data: z.array(KeyOut) }) } } } },
  }),
  async (c) => {
    const { data, error } = await c.var.supabase
      .from('api_keys')
      .select('id, name, key_prefix, scopes, created_at, last_used_at, revoked_at, expires_at')
      .order('created_at', { ascending: false })
    if (error) throw new HTTPException(500, { message: error.message })
    return c.json({ data: data ?? [] }, 200)
  },
)

apiKeys.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post', path: '/api-keys', tags: ['API keys'], summary: 'Create an API key (shown once)',
    request: { body: { required: true, content: { 'application/json': { schema: z.object({ name: z.string().min(1).max(80), scopes: z.array(Scope).default(['read']), expires_in_days: z.number().int().min(1).max(365).optional() }) } } } },
    responses: { 201: { description: 'Created', content: { 'application/json': { schema: z.object({ id: z.string().uuid(), key: z.string() }) } } } },
  }),
  async (c) => {
    const { name, scopes, expires_in_days } = c.req.valid('json')
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
    const key = `slh_${secret}`
    const { data, error } = await c.var.supabase
      .from('api_keys')
      .insert({
        account_id: c.var.accountId,
        name,
        scopes,
        key_prefix: key.slice(0, 10),
        key_hash: await sha256Hex(key),
        expires_at: expires_in_days ? new Date(Date.now() + expires_in_days * 86400000).toISOString() : null,
      })
      .select('id')
      .single()
    if (error || !data) throw new HTTPException(403, { message: error?.message ?? 'Not allowed' })
    await c.var.supabase.rpc('audit_event', { action: 'api_key.created', entity: 'api_key', entity_id: data.id })
    return c.json({ id: data.id, key }, 201)
  },
)

apiKeys.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post', path: '/api-keys/{id}/revoke', tags: ['API keys'], summary: 'Revoke an API key',
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: { 204: { description: 'Revoked' } },
  }),
  async (c) => {
    const { id } = c.req.valid('param')
    const { error } = await c.var.supabase.from('api_keys').update({ revoked_at: new Date().toISOString() }).eq('id', id)
    if (error) throw new HTTPException(403, { message: error.message })
    await c.var.supabase.rpc('audit_event', { action: 'api_key.revoked', entity: 'api_key', entity_id: id })
    return c.body(null, 204)
  },
)
