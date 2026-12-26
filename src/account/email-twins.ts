import type { PrismaClient } from '@prisma/client';
import { normaliseEmail } from '../common/email-identity';

/**
 * Accounts whose addresses differ only by case, read for the operator
 * (scripts/email-twins.ts). They predate the rule that an address is one
 * account in any case (common/email-identity.ts); nothing merges or changes them,
 * here or anywhere. A unique index on the lower-cased address can only be
 * built once this finds none.
 */

export interface TwinAccount {
  id: string;
  email: string;
  createdAt: Date;
  /** The last time one of its refresh tokens was issued or used: the schema records no sign-in time of its own. */
  lastSeenAt: Date | null;
  emailVerified: boolean;
  disabled: boolean;
  memberships: number;
  activeRefreshTokens: number;
  passkeys: number;
  wallets: number;
  linkedIdentities: number;
}

export interface EmailTwinsReport {
  groups: TwinAccount[][];
  /** Addresses still stored with a capital letter, twins included. */
  storedWithCapitals: number;
}

type TwinsDb = Pick<PrismaClient, '$queryRaw' | 'user' | 'refreshToken'>;

/** The first character of the local part and the domain: enough to see which mailbox, not to read it. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return `${email.slice(0, 1)}***`;
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/** The rows that share an address once case is set aside, oldest first; a row alone at its address is left out. */
export function groupTwins<T extends { email: string; createdAt: Date }>(rows: T[]): T[][] {
  const byAddress = new Map<string, T[]>();
  for (const row of rows) {
    const key = normaliseEmail(row.email);
    byAddress.set(key, [...(byAddress.get(key) ?? []), row]);
  }
  return [...byAddress.entries()]
    .filter(([, group]) => group.length > 1)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, group]) =>
      // Oldest first; two made in the same instant keep one order from run to run.
      [...group].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.email < b.email ? -1 : 1),
      ),
    );
}

/** Reads only: no row is written by this module. */
export async function readEmailTwins(db: TwinsDb, now = new Date()): Promise<EmailTwinsReport> {
  const [capitals] = await db.$queryRaw<Array<{ count: number }>>`
    SELECT count(*)::int AS "count" FROM "users" WHERE "email" <> lower("email")`;
  const twinIds = await db.$queryRaw<Array<{ id: string }>>`
    SELECT u."id" FROM "users" u
    WHERE u."email" IS NOT NULL AND EXISTS (
      SELECT 1 FROM "users" o WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email")
    )`;
  const ids = twinIds.map((r) => r.id);
  const users = await db.user.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      email: true,
      createdAt: true,
      emailVerified: true,
      disabledAt: true,
      _count: {
        select: { memberships: true, passkeys: true, wallets: true, oauthIdentities: true },
      },
    },
  });
  const tokens = await db.refreshToken.findMany({
    where: { userId: { in: ids } },
    select: { userId: true, revoked: true, expiresAt: true, createdAt: true, lastUsedAt: true },
  });
  const accounts = users.map((u): TwinAccount => {
    const own = tokens.filter((t) => t.userId === u.id);
    const seen = own.map((t) => (t.lastUsedAt ?? t.createdAt).getTime());
    return {
      id: u.id,
      email: u.email ?? '',
      createdAt: u.createdAt,
      lastSeenAt: seen.length > 0 ? new Date(Math.max(...seen)) : null,
      emailVerified: u.emailVerified,
      disabled: u.disabledAt !== null,
      memberships: u._count.memberships,
      activeRefreshTokens: own.filter((t) => !t.revoked && t.expiresAt > now).length,
      passkeys: u._count.passkeys,
      wallets: u._count.wallets,
      linkedIdentities: u._count.oauthIdentities,
    };
  });
  return { groups: groupTwins(accounts), storedWithCapitals: capitals?.count ?? 0 };
}

const day = (at: Date | null): string => (at ? at.toISOString().slice(0, 10) : 'never');

/** What the operator reads: one block per address, one line per account, addresses masked. */
export function formatEmailTwins(report: EmailTwinsReport): string[] {
  const lines = [`addresses stored with a capital letter: ${report.storedWithCapitals}`];
  if (report.groups.length === 0) return [...lines, 'no twins'];
  lines.push(`addresses held by more than one account: ${report.groups.length}`);
  report.groups.forEach((group, index) => {
    lines.push(`group ${index + 1}: ${group.length} accounts`);
    for (const a of group) {
      lines.push(
        `  ${a.id}  ${maskEmail(a.email)}  created ${day(a.createdAt)}  last seen ${day(a.lastSeenAt)}` +
          `  ${a.emailVerified ? 'verified' : 'unverified'}  ${a.disabled ? 'disabled' : 'active'}` +
          `  memberships ${a.memberships}  refresh tokens ${a.activeRefreshTokens}  passkeys ${a.passkeys}` +
          `  wallets ${a.wallets}  identities ${a.linkedIdentities}`,
      );
    }
  });
  return lines;
}
