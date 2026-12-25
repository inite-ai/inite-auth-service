/**
 * List, and with --apply remove, stored OAuth clients nobody ever used.
 *
 *   npm run clients:prune                       # dry run (default): what would be removed, read-only
 *   npm run clients:prune -- --apply            # remove them
 *   npm run clients:prune -- --prefix test-flow-   # also consider clients whose id starts with this
 *
 * In the production image (no ts-node), compiled by `npm run build`
 * (tsconfig.scripts.json):
 *
 *   docker exec inite-auth-service node dist/cli/scripts/clients-prune.js [--apply] [--prefix <p>]...
 *
 * What is considered: clients whose client_id is a URL (they named themselves
 * with a Client ID Metadata Document), plus any `--prefix`. What is removed:
 * only a public client with no credential that is not in clients/*.json, is
 * not first-party, holds no operator power, is bound to no company, and has
 * no consent, no refresh token, no authorization code, no agent, no device
 * authorization and no successful event. Everything else is listed as kept,
 * with the reason. The delete repeats the condition, so a client that was
 * approved between the listing and the delete stays.
 *
 * It runs where DATABASE_URL reaches the auth database. docs/CLIENTS.md.
 */

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { loadManifests } from '../src/clients/load';
import { describeEntry, prunePlan, type PruneStore, removeUnused } from '../src/clients/prune';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const prefixes = args.flatMap((a, i) =>
  a === '--prefix' && args[i + 1] ? [args[i + 1] as string] : [],
);

async function main(): Promise<void> {
  const managed = new Set(loadManifests().map((m) => m.clientId));
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const db = prisma as unknown as PruneStore;
  try {
    const plan = await prunePlan(db, { managed, prefixes });
    for (const entry of plan) console.log(describeEntry(entry));
    const unused = plan.filter((entry) => entry.kept.length === 0);
    console.log(
      `\n${plan.length} considered, ${unused.length} never used, ${plan.length - unused.length} kept.`,
    );
    if (!apply) {
      if (unused.length)
        console.log('Dry run: nothing was removed. Run again with --apply to remove them.');
      return;
    }
    let removed = 0;
    for (const { client } of unused) {
      const gone = await removeUnused(db, client.clientId);
      console.log(`${gone ? 'removed' : 'kept (used since the listing)'}  ${client.clientId}`);
      if (gone) removed += 1;
    }
    console.log(`${removed} removed.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
