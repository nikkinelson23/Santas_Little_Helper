import 'server-only'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { createAdminClient } from '@/lib/supabase/admin'
import { aiAvailable, transcriptionAvailable } from '../ai/client'
import { requireUser, type AppEnv } from '../context'
import { buildAccountExport } from '../export'
import { deleteAccountObjects, EXPORT_BUCKET, USER_BUCKETS } from '../storage'

export const account = new OpenAPIHono<AppEnv>()

const Me = z.object({
  user_id: z.string().uuid(),
  account_id: z.string().uuid(),
  display_name: z.string().nullable(),
  time_zone: z.string(),
  ai_enabled: z.boolean(),
  ai_available: z.boolean().describe('Server has an AI key configured; hide AI features when false'),
  transcription_available: z.boolean().describe('Server speech-to-text configured; otherwise use browser dictation'),
})

account.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'get',
    path: '/me',
    tags: ['Account'],
    summary: 'The signed-in user, their profile and current account',
    responses: { 200: { description: 'OK', content: { 'application/json': { schema: Me } } } },
  }),
  async (c) => {
    const { data, error } = await c.var.supabase
      .from('profiles')
      .select('display_name, time_zone, ai_enabled')
      .eq('id', c.var.userId)
      .single()
    if (error) throw new HTTPException(500, { message: error.message })
    return c.json(
      {
        user_id: c.var.userId,
        account_id: c.var.accountId,
        ...data,
        ai_available: aiAvailable(),
        transcription_available: transcriptionAvailable(),
      },
      200,
    )
  },
)

account.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/export',
    tags: ['Account'],
    summary: 'Export all account data (JSON + CSV + files) as a ZIP',
    description: 'Builds the export, stores it privately for 7 days and returns a download link valid for 1 hour.',
    responses: {
      200: {
        description: 'Export ready',
        content: { 'application/json': { schema: z.object({ url: z.string().url(), expires_in: z.number(), bytes: z.number() }) } },
      },
    },
  }),
  async (c) => {
    const { supabase, accountId, userId } = c.var
    const zip = await buildAccountExport(supabase, accountId)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const path = `${accountId}/export-${stamp}.zip`

    // Clients cannot write to the exports bucket; the server stores the file
    // under the verified account folder, and the user reads it back via RLS.
    const admin = createAdminClient()
    const { error: upErr } = await admin.storage.from(EXPORT_BUCKET).upload(path, zip, { contentType: 'application/zip' })
    if (upErr) throw new HTTPException(500, { message: `Could not store export: ${upErr.message}` })

    const { data: signed, error: signErr } = await supabase.storage
      .from(EXPORT_BUCKET)
      .createSignedUrl(path, 3600, { download: `santas-little-helper-export-${stamp}.zip` })
    if (signErr || !signed) throw new HTTPException(500, { message: 'Could not sign export link' })

    await supabase.rpc('audit_event', { action: 'account.exported', entity: 'account', entity_id: accountId })
    void userId
    return c.json({ url: signed.signedUrl, expires_in: 3600, bytes: zip.byteLength }, 200)
  },
)

const DeleteBody = z.object({ confirm: z.literal('DELETE MY ACCOUNT') })

account.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/account/delete',
    tags: ['Account'],
    summary: 'Permanently delete the account, all its data and files, and the login',
    request: { body: { content: { 'application/json': { schema: DeleteBody } }, required: true } },
    responses: { 200: { description: 'Deleted', content: { 'application/json': { schema: z.object({ deleted: z.literal(true), files_removed: z.number() }) } } } },
  }),
  async (c) => {
    const { supabase, accountId, userId } = c.var

    // Verify ownership as the user (RLS-checked) before using the admin client.
    const { data: membership } = await supabase
      .from('account_members')
      .select('role')
      .eq('account_id', accountId)
      .eq('user_id', userId)
      .single()
    if (membership?.role !== 'owner') throw new HTTPException(403, { message: 'Only the account owner can delete it' })

    const admin = createAdminClient()
    const filesRemoved = await deleteAccountObjects(admin, accountId, [...USER_BUCKETS, EXPORT_BUCKET])

    // Cascades to every table with account_id ... on delete cascade.
    const { error: delErr } = await admin.from('accounts').delete().eq('id', accountId)
    if (delErr) throw new HTTPException(500, { message: `Could not delete account data: ${delErr.message}` })

    const { count } = await admin
      .from('account_members')
      .select('account_id', { count: 'exact', head: true })
      .eq('user_id', userId)
    if (!count) {
      const { error: userErr } = await admin.auth.admin.deleteUser(userId)
      if (userErr) throw new HTTPException(500, { message: `Data deleted, but login removal failed: ${userErr.message}` })
    }

    await supabase.auth.signOut().catch(() => undefined)
    return c.json({ deleted: true as const, files_removed: filesRemoved }, 200)
  },
)
