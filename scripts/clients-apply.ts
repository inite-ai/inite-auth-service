/**
 * Apply clients/*.json to the database: the one way a first-party OAuth
 * client is created or changed. No hand-written SQL.
 *
 *   npm run clients:apply                  # dry run (default): the diff, read-only
 *   npm run clients:apply -- --check       # exit 2 on any drift, 0 when in sync
 *   npm run clients:apply -- --apply       # write it, in one transaction, after a backup
 *   npm run clients:apply -- --apply --rotate inite-rent
 *
 * In the production image (no ts-node) the same script is compiled by
 * `npm run build` (tsconfig.scripts.json) to dist/cli/scripts/clients-apply.js,
 * with the manifests of that build in dist/cli/clients/:
 *
 *   docker exec inite-auth-service node dist/cli/scripts/clients-apply.js [--check | --apply]
 *
 * Nothing runs --check on a schedule today; it is run by hand.
 *
 * Secrets: a new client (or --rotate) gets 32 random bytes. The plaintext is
 * never printed: it goes over stdin to `gh secret set <secret.name> --repo
 * <repo> [--env <environment>]`, or with `--secret-sink file` to the chmod-600
 * client-secrets.local.env (scripts/lib/secret-out.ts). Only the bcrypt hash
 * reaches the database. A rotation keeps the previous hash for two hours.
 * A public client (`overrides.public`) has no secret: it is created with the
 * hash of a throwaway value that is never delivered, and is never rotated.
 * A dry run, --check, and an --apply with nothing to create or rotate never
 * mint a secret, so they never need `gh`. The image has no `gh`: there, a new
 * client or a rotation takes `--secret-sink file`.
 *
 * It runs where DATABASE_URL reaches the auth database, from a reviewed
 * commit. Commands and the secret hand-off: docs/CLIENTS.md.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, fchmodSync, openSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import * as crypto from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcryptjs';
import { loadManifests } from '../src/clients/load';
import { type ClientManifest, type ClientRow, deriveClient, describePlan, MANAGED_FIELDS, planApply, takesSecret } from '../src/clients/manifest';
import { writeSecretToFile } from './lib/secret-out';

const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const opt = (f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const ROTATE_GRACE_MS = 2 * 60 * 60 * 1000;

const SELECT = Object.fromEntries([...MANAGED_FIELDS, 'clientId'].map((f) => [f, true])) as Record<keyof ClientRow, true>;

/** A row's columns as Prisma writes them: a JSON column is cleared with DbNull, never a bare null. */
function writable<T extends { demoPersonas?: unknown }>(data: T): T & { demoPersonas?: Prisma.InputJsonValue | typeof Prisma.DbNull } {
  if (!('demoPersonas' in data)) return data as never;
  return { ...data, demoPersonas: data.demoPersonas === null ? Prisma.DbNull : (data.demoPersonas as Prisma.InputJsonValue) };
}

function deliverSecret(m: ClientManifest, secret: string): void {
  const sink = opt('--secret-sink') ?? 'gh';
  if (sink === 'file') {
    const path = writeSecretToFile(`${m.clientId.toUpperCase().replace(/-/g, '_')}_${m.secret?.name ?? 'CLIENT_SECRET'}`, secret);
    console.log(`  secret for ${m.clientId}: written to ${path} (chmod 600); move it, then delete the file`);
    return;
  }
  if (!m.repo || !m.secret) throw new Error(`${m.clientId}: no repo/secret in the manifest, so the secret has nowhere to go`);
  const ghArgs = ['secret', 'set', m.secret.name, '--repo', m.repo, ...(m.secret.environment ? ['--env', m.secret.environment] : [])];
  // stdin only: the value never appears in argv, the environment or a log.
  execFileSync('gh', ghArgs, { input: secret, stdio: ['pipe', 'ignore', 'inherit'] });
  console.log(`  secret for ${m.clientId}: set as ${m.repo} ${m.secret.name}`);
}

function backup(rows: unknown[]): string {
  const path = resolve(`clients-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.local.json`);
  const fd = openSync(path, 'wx', 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, JSON.stringify(rows, null, 1));
  } finally {
    closeSync(fd);
  }
  return path;
}

async function main(): Promise<void> {
  const manifests = loadManifests();
  const wanted = manifests.map(deriveClient);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const current = (await prisma.oAuthClient.findMany({ where: { NOT: { clientId: { startsWith: 'dcr_' } } }, select: SELECT })) as ClientRow[];
    const plan = planApply(wanted, current);
    const rotate = opt('--rotate');
    const rotated = rotate ? wanted.find((w) => w.clientId === rotate) : undefined;
    if (rotated && !takesSecret(rotated)) throw new Error(`--rotate ${rotate}: a public client has no secret to rotate`);
    console.log(describePlan(plan));
    if (rotate) console.log(`* rotate the secret of ${rotate}`);

    const drift = plan.create.length + plan.update.length + plan.unmanaged.length > 0;
    if (flag('--check')) process.exit(drift ? 2 : 0);
    if (!flag('--apply')) {
      console.log('\n(dry run: nothing written; --apply to write)');
      return;
    }

    const touched = [...plan.update.map((u) => u.clientId), ...(rotate ? [rotate] : [])];
    const before = await prisma.oAuthClient.findMany({ where: { clientId: { in: touched } } });
    if (before.length) console.log(`backup of ${before.length} row(s): ${backup(before)}`);

    const byId = new Map(manifests.map((m) => [m.clientId, m]));
    // Secrets are minted and delivered before the rows that hash them are
    // written: a failed delivery leaves the database as it was.
    const minted = new Map<string, string>();
    for (const id of [...plan.create.map((c) => c.clientId), ...(rotate ? [rotate] : [])]) {
      const m = byId.get(id);
      if (!m) throw new Error(`--rotate ${id}: no manifest`);
      const secret = crypto.randomBytes(32).toString('base64url');
      // A public client authenticates by PKCE alone; the column is required,
      // so it holds the hash of a value nobody ever receives.
      if (takesSecret(deriveClient(m))) deliverSecret(m, secret);
      minted.set(id, await bcrypt.hash(secret, 10));
    }

    await prisma.$transaction(async (tx) => {
      for (const c of plan.create) {
        await tx.oAuthClient.create({ data: { ...writable(c), clientSecretHash: minted.get(c.clientId)! } });
      }
      for (const u of plan.update) {
        const data = writable(Object.fromEntries(Object.entries(u.changes).map(([f, d]) => [f, d!.to])));
        await tx.oAuthClient.update({ where: { clientId: u.clientId }, data });
      }
      if (rotate && !plan.create.some((c) => c.clientId === rotate)) {
        const row = await tx.oAuthClient.findUniqueOrThrow({ where: { clientId: rotate }, select: { clientSecretHash: true } });
        await tx.oAuthClient.update({
          where: { clientId: rotate },
          data: {
            clientSecretHash: minted.get(rotate)!,
            previousSecretHash: row.clientSecretHash,
            previousSecretExpiresAt: new Date(Date.now() + ROTATE_GRACE_MS),
          },
        });
      }
    });

    const after = planApply(wanted, (await prisma.oAuthClient.findMany({ where: { NOT: { clientId: { startsWith: 'dcr_' } } }, select: SELECT })) as ClientRow[]);
    console.log(`\napplied. Now: ${describePlan({ ...after, unmanaged: [] })}`);
    if (after.unmanaged.length) console.log(`unmanaged, left as they are: ${after.unmanaged.join(', ')}`);
    const declares = [...plan.create.filter((c) => c.demoPersonas), ...plan.update.filter((u) => u.changes.demoPersonas)];
    if (declares.length) {
      console.log(`demo personas changed for ${declares.map((c) => c.clientId).join(', ')}: run seed-demo-org to write their accounts (a persona without one is refused)`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(`clients-apply: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
