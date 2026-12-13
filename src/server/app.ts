import 'server-only'
import { OpenAPIHono } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { account } from './routes/account'
import { apiKeys } from './routes/api-keys'
import { assistant } from './routes/assistant'
import { cron } from './routes/cron'
import { appreciation } from './routes/appreciation'
import { files } from './routes/files'
import { contacts } from './routes/contacts'
import { shareFormsOwner, shareFormsPublic } from './share-forms'
import { reminders, remindersCron } from './routes/reminders'

// Versioned REST API. Feature threads: create src/server/routes/<feature>.ts
// exporting an OpenAPIHono<AppEnv> that uses requireUser, then mount it below.
export const app = new OpenAPIHono().basePath('/api/v1')

app.get('/health', (c) => c.json({ ok: true, version: process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev' }))

app.route('/', account)
app.route('/', files)
app.route('/', apiKeys)
app.route('/', cron)
app.route('/', contacts)
app.route('/', shareFormsPublic()) // favorite-things forms: public submit (token-validated, no login)
app.route('/', shareFormsOwner())  // favorite-things forms: owner screens (requireUser)
app.route('/', reminders)
app.route('/', remindersCron)
app.route('/', assistant)
app.route('/', appreciation)

app.doc31('/openapi.json', {
  openapi: '3.1.0',
  info: {
    title: "The Merry Little Ledger API",
    version: '1.0.0',
    description:
      'Authenticate with the Supabase session cookie (web) or `Authorization: Bearer <Supabase access token>`. Every request is scoped to the caller\'s account by row-level security.',
  },
})

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status)
  console.error(err)
  return c.json({ error: 'Internal error' }, 500)
})

app.notFound((c) => c.json({ error: 'Not found' }, 404))
