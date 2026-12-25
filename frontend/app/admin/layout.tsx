import { buildNoindexMetadata } from '@/lib/seo'

// This route is listed in APP_PATHS (app/robots.ts) as never indexable: the
// directive lives here (scripts/check-noindex.mjs reads the layout), or the
// root layout's `index, follow` applies by default. Not the page's gate: the
// page asks for itself (lib/access.ts).
export const metadata = buildNoindexMetadata()

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
