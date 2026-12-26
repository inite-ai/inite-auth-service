import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createRevocationReader } from '../../packages/resource/src/revocation';
import { revocationHash } from '../../src/revocation/revocation-feed';
import { closeDb, db } from './support/db';
import { baseUrl } from './support/env';
import {
  authorize,
  exchangeCode,
  pkce,
  registerPublicClient,
  signedInPerson,
  tokensForNewPerson,
} from './support/flows';
import { claims, Visitor } from './support/http';

const ROOT = resolve(__dirname, '../..');
const FEED = '/v1/oauth/revocations';

/** scripts/account.ts as an operator runs it, over the application's own environment. */
function cli(...args: string[]): { status: number | null; out: string } {
  const run = spawnSync(
    process.execPath,
    [
      '-r',
      'ts-node/register/transpile-only',
      '-r',
      'tsconfig-paths/register',
      'scripts/account.ts',
      ...args,
    ],
    { cwd: ROOT, env: process.env, encoding: 'utf8' },
  );
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Disabling an account reaches a resource server in seconds.
 *
 * The resource server here is the published reader (@inite/auth-resource
 * `createRevocationReader`) over HTTP against the running application, asked
 * the way a product under traffic asks it. The account is disabled by the
 * operator CLI, which is the service the admin API calls.
 */
describe('the revocation feed, end to end', () => {
  afterAll(closeDb);

  it('a disabled account’s access token is refused by a resource server within two poll intervals', async () => {
    const { access_token, person } = await tokensForNewPerson();
    const token = claims(access_token);
    const reader = createRevocationReader({ issuer: baseUrl() });
    expect(await reader.check(token)).toEqual({ refused: false, stale: false });

    const dry = cli('disable', '--id', person.userId, '--reason', 'e2e');
    expect(dry.out).toContain('dry run');
    expect(dry.out).not.toContain(person.email);
    expect((await db().user.findUnique({ where: { id: person.userId } }))?.disabledAt).toBeNull();

    const done = cli('disable', '--id', person.userId, '--reason', 'e2e', '--apply');
    expect(done).toMatchObject({ status: 0 });
    const disabledAt = Date.now();

    let refusedAfterMs = -1;
    while (Date.now() - disabledAt < 15_000) {
      if ((await reader.check(token)).refused) {
        refusedAfterMs = Date.now() - disabledAt;
        break;
      }
      await sleep(100);
    }
    // The measured time is the point of the run.
    process.stderr.write(
      `revocation propagation: refused ${refusedAfterMs} ms after the disable returned\n`,
    );
    expect(refusedAfterMs).toBeGreaterThanOrEqual(0);
    expect(refusedAfterMs).toBeLessThan(2 * reader.state().pollSeconds * 1000);

    // What the CLI did is what the admin API does: state, refresh tokens, audit row.
    const user = await db().user.findUnique({ where: { id: person.userId } });
    expect(user?.disabledAt).not.toBeNull();
    expect(
      await db().refreshToken.count({ where: { userId: person.userId, revoked: false } }),
    ).toBe(0);
    const audit = await db().oAuthAuditLog.findFirst({
      where: { event: 'admin.user.disabled', sub: user!.did },
      orderBy: { ts: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({
      actor: 'cli:scripts/account',
      reason: 'e2e',
      feedWritten: true,
    });

    // Given back, the old token stays refused and one signed now is not.
    expect(cli('enable', '--id', person.userId, '--reason', 'e2e', '--apply').status).toBe(0);
    await reader.refresh();
    expect((await reader.check(token)).refused).toBe(true);
    expect((await reader.check({ ...token, iat: Math.floor(Date.now() / 1000) + 2 })).refused).toBe(
      false,
    );
  }, 60_000);

  it('an account disabled by a row edit reaches the feed when the operator signals it', async () => {
    const { access_token, person } = await tokensForNewPerson();
    const token = claims(access_token);
    expect(cli('signal', '--id', person.userId, '--apply').out).toContain('not disabled');

    await db().user.update({ where: { id: person.userId }, data: { disabledAt: new Date() } });
    // The row edit ended nothing: the refresh token is live and the feed does not know.
    expect(
      await db().refreshToken.count({ where: { userId: person.userId, revoked: false } }),
    ).toBeGreaterThan(0);
    const reader = createRevocationReader({ issuer: baseUrl() });
    expect((await reader.check(token)).refused).toBe(false);

    expect(cli('signal', '--id', person.userId, '--apply')).toMatchObject({ status: 0 });
    await reader.refresh();
    expect((await reader.check(token)).refused).toBe(true);
    expect(
      await db().refreshToken.count({ where: { userId: person.userId, revoked: false } }),
    ).toBe(0);
  }, 60_000);

  it('a code presented twice ends the access token its first redemption issued', async () => {
    const visitor = new Visitor();
    const person = await signedInPerson(visitor);
    const clientId = await registerPublicClient(visitor);
    const proof = pkce();
    const { code } = await authorize(visitor, clientId, proof);
    const first = await exchangeCode(visitor, { clientId, code: code!, verifier: proof.verifier });
    expect(first.status).toBe(200);
    const token = claims(String(first.body.access_token));
    const reader = createRevocationReader({ issuer: baseUrl() });
    expect(await reader.check(token)).toEqual({ refused: false, stale: false });

    const again = await exchangeCode(visitor, { clientId, code: code!, verifier: proof.verifier });
    expect(again.status).toBe(400);

    await reader.refresh();
    expect((await reader.check(token)).refused).toBe(true);
    expect(
      await db().refreshToken.count({ where: { userId: person.userId, clientId, revoked: false } }),
    ).toBe(0);
    // The account stands: what it signs in for next is not behind the mark.
    expect((await db().user.findUnique({ where: { id: person.userId } }))?.disabledAt).toBeNull();
    expect((await reader.check({ ...token, iat: Math.floor(Date.now() / 1000) + 2 })).refused).toBe(
      false,
    );
  }, 60_000);

  it('the feed names hashes only, pages by cursor, and checks credentials that are sent', async () => {
    const { access_token } = await tokensForNewPerson();
    const sub = String(claims(access_token).sub);
    const visitor = new Visitor();
    const first = await visitor.get(FEED);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      reset: true,
      poll_seconds: 5,
      fail_closed_after_seconds: 60,
    });
    expect(JSON.stringify(first.body)).not.toContain('did:');
    const hashes = (first.body.entries as Array<{ h: string }>).map((e) => e.h);
    expect(hashes).not.toContain(revocationHash('sub', sub));

    const next = await visitor.get(
      `${FEED}?since=${encodeURIComponent(String(first.body.cursor))}`,
    );
    expect(next.body).toMatchObject({ reset: false, entries: [], cursor: first.body.cursor });

    const wrong = await fetch(`${baseUrl()}${FEED}`, {
      headers: { authorization: `Basic ${Buffer.from('no-such-client:x').toString('base64')}` },
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
  });

  it('the CLI refuses an unknown id and a disable without a reason', () => {
    expect(
      cli('disable', '--id', '00000000-0000-4000-8000-00000000dead', '--reason', 'x', '--apply')
        .out,
    ).toContain('refused');
    expect(cli('disable', '--id', '00000000-0000-4000-8000-00000000dead').out).toContain(
      '--reason',
    );
    expect(cli('nonsense').out).toContain('usage');
  });
});
