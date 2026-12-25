import AdminConsole from '@/components/admin/AdminConsole'
import { access } from '@/lib/access'

/**
 * The admin console. The gate is this page's own first statement: the layout
 * beside it is not rendered again on a navigation, and the console is a
 * client component, which cannot ask. A visitor with no session is sent to
 * sign in, an account that is not the platform's operator to its own page.
 * The API still decides every admin request by itself.
 */
export default async function AdminPage() {
  await access.page('console')
  return <AdminConsole />
}
