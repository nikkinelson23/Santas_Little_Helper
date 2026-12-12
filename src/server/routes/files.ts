import 'server-only'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { requireUser, type AppEnv } from '../context'
import { accountObjectPath, USER_BUCKETS } from '../storage'

export const files = new OpenAPIHono<AppEnv>()

const Bucket = z.enum(USER_BUCKETS)
const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif',
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3',
  'audio/wav': 'wav', 'audio/aac': 'aac', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/csv': 'csv',
}

files.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/files/upload-url',
    tags: ['Files'],
    summary: 'Get a one-time signed upload URL inside your account folder',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: z.object({ bucket: Bucket, content_type: z.string(), folder: z.string().regex(/^[a-z0-9-]{1,40}$/).default('misc') }) } },
      },
    },
    responses: {
      200: { description: 'OK', content: { 'application/json': { schema: z.object({ bucket: z.string(), path: z.string(), token: z.string(), signed_url: z.string() }) } } },
    },
  }),
  async (c) => {
    const { bucket, content_type, folder } = c.req.valid('json')
    const ext = EXT[content_type]
    if (!ext) throw new HTTPException(415, { message: 'Unsupported file type' })
    const path = accountObjectPath(c.var.accountId, folder, `${crypto.randomUUID()}.${ext}`)
    // Runs as the user: the storage INSERT policy re-checks the account folder.
    const { data, error } = await c.var.supabase.storage.from(bucket).createSignedUploadUrl(path)
    if (error || !data) throw new HTTPException(403, { message: error?.message ?? 'Upload not allowed' })
    return c.json({ bucket, path, token: data.token, signed_url: data.signedUrl }, 200)
  },
)

files.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/files/view-url',
    tags: ['Files'],
    summary: 'Get a short-lived signed URL to view a file you own',
    request: { body: { required: true, content: { 'application/json': { schema: z.object({ bucket: Bucket, path: z.string().max(400) }) } } } },
    responses: { 200: { description: 'OK', content: { 'application/json': { schema: z.object({ url: z.string(), expires_in: z.number() }) } } } },
  }),
  async (c) => {
    const { bucket, path } = c.req.valid('json')
    if (!path.startsWith(`${c.var.accountId}/`)) throw new HTTPException(404, { message: 'Not found' })
    const { data, error } = await c.var.supabase.storage.from(bucket).createSignedUrl(path, 600)
    if (error || !data) throw new HTTPException(404, { message: 'Not found' })
    return c.json({ url: data.signedUrl, expires_in: 600 }, 200)
  },
)
