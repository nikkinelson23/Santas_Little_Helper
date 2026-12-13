import 'server-only'
import { requireUser } from '../context'
import { buildContactsRouter } from './contacts-router'

// The Nice List: contact and office profiles. Mounted in src/server/app.ts.
export const contacts = buildContactsRouter(requireUser)
