/**
 * The server's gate for this UI's pages (the INITE family's access model):
 *
 *   export default async function AdminPage() {
 *     await access.page('console')
 *     return <AdminConsole />
 *   }
 *
 * A layout is not rendered again on a navigation inside it, and a client
 * component cannot ask: a gated page is a server component that calls this
 * first and renders its client part. Server only.
 */
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { createAccess, sessionCaller } from './access-gate'
// The gate decides by the policy (access-gate.ts reads it): no role is named here.
import type { Section } from './access-policy'

// The API inside the deployment's network, as next.config.js reaches it.
const API = process.env.BACKEND_URL || 'http://auth-service:3002'

export const access = createAccess({
  resolve: async () => sessionCaller(API, (await headers()).get('cookie')),
  redirect,
})

export type { Section }
