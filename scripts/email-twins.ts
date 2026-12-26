/**
 * List the accounts whose e-mail addresses differ only by case, from inside
 * the container.
 *
 *   node dist/cli/scripts/email-twins.js
 *
 * An address is one account in whatever case it is typed
 * (src/common/email-identity.ts). Accounts made before that rule may share
 * an address in two spellings; each still signs in by its own. This prints
 * them, one group per address, with what an operator needs to decide which
 * account keeps the address: id, creation day, the day a refresh token was
 * last issued or used, whether the address is verified, whether the account
 * is disabled, and how many memberships, live refresh tokens, passkeys,
 * wallets and linked identities it has. Addresses are masked. It also prints
 * how many addresses are still stored with a capital letter.
 *
 * Read-only: there is no flag that writes. Exit code 0 and the line
 * "no twins" when no address is shared, 1 when one is, so a migration that
 * makes the lower-cased address unique can be held until this is clean.
 *
 * Runs in the production image (compiled by `npm run build`, like account
 * and superadmin).
 */

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { formatEmailTwins, readEmailTwins } from '../src/account/email-twins';

async function main(): Promise<void> {
  if (process.argv.length > 2)
    throw new Error('usage: email-twins.js (no arguments: it only reads)');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const report = await readEmailTwins(prisma);
    formatEmailTwins(report).forEach((line) => console.log(line));
    process.exitCode = report.groups.length === 0 ? 0 : 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
