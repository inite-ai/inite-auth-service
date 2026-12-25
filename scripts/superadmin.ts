/**
 * Who is a superadmin, and the one way to make one when nobody can reach the
 * console.
 *
 *   node dist/cli/scripts/superadmin.js list      # read-only
 *   node dist/cli/scripts/superadmin.js check     # read-only; exit 1 while nobody can use the role
 *   node dist/cli/scripts/superadmin.js check --quiet   # the same, counts only (for a deploy log)
 *   node dist/cli/scripts/superadmin.js grant --id <uuid> --email <address>           # dry run
 *   node dist/cli/scripts/superadmin.js grant --id <uuid> --email <address> --apply
 *
 * Runs in the production image (compiled by `npm run build`, like
 * clients-apply). The id and the email must name the same verified account;
 * the grant is written to the audit log. It never creates an account.
 */

import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { planGrant, preflight, type SuperadminRow } from '../src/admin/superadmin-grant';

const args = process.argv.slice(2);
const opt = (f: string) => (args.includes(f) ? (args[args.indexOf(f) + 1] ?? '') : '');
const SELECT = { id: true, email: true, emailVerified: true, disabledAt: true, metadata: true } as const;

function show(r: SuperadminRow): string {
  const notes = [r.emailVerified ? '' : 'email not verified', r.disabledAt ? 'disabled' : '']
    .filter(Boolean)
    .join(', ');
  return `  ${r.id}  ${r.email ?? '(no email)'}${notes ? ` (${notes})` : ''}`;
}

const quiet = args.includes('--quiet');

function section(title: string, rows: SuperadminRow[]): void {
  console.log(`${title}: ${rows.length}`);
  if (!quiet) rows.forEach((r) => console.log(show(r)));
}

function list(rows: SuperadminRow[]): boolean {
  const { ok, holders, idle, unscoped } = preflight(rows);
  section('superadmin role, verified and not disabled', holders);
  section('superadmin role on an unverified or disabled account', idle);
  section('marked admin with neither the role nor a company (no access)', unscoped);
  return ok;
}

async function grant(prisma: PrismaClient, rows: SuperadminRow[]): Promise<void> {
  const plan = planGrant(rows, { id: opt('--id'), email: opt('--email') });
  if (plan.kind === 'refuse') throw new Error(`refused: ${plan.reason}`);
  if (plan.kind === 'already') {
    console.log(`${plan.id} already holds the superadmin role`);
    return;
  }
  console.log(`${plan.id}: roles -> ${JSON.stringify(plan.metadata.roles)}`);
  if (!args.includes('--apply')) {
    console.log('(dry run: --apply writes it)');
    return;
  }
  await prisma.$transaction(async (tx) => {
    // Only the roles key is written, and only while the account is still the one named.
    const written = await tx.$executeRaw`
      UPDATE "users"
         SET "metadata" = (CASE WHEN jsonb_typeof("metadata") = 'object' THEN "metadata" ELSE '{}'::jsonb END)
                          || ${JSON.stringify({ roles: plan.metadata.roles })}::jsonb,
             "updatedAt" = now()
       WHERE "id" = ${plan.id}::uuid AND "email" = ${opt('--email')}
         AND "emailVerified" AND "disabledAt" IS NULL`;
    if (written !== 1) throw new Error('refused: the account changed meanwhile');
    await tx.oAuthAuditLog.create({
      data: {
        event: 'user.superadmin_granted',
        success: true,
        metadata: { userId: plan.id, via: 'scripts/superadmin' } satisfies Prisma.InputJsonObject,
      },
    });
  });
  console.log('granted');
}

async function main(): Promise<void> {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const rows = await prisma.user.findMany({ select: SELECT, orderBy: { createdAt: 'asc' } });
    const command = args[0];
    if (command === 'list') list(rows);
    else if (command === 'check') process.exitCode = list(rows) ? 0 : 1;
    else if (command === 'grant') await grant(prisma, rows);
    else throw new Error('usage: superadmin.js list | check | grant --id <uuid> --email <address> [--apply]');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
