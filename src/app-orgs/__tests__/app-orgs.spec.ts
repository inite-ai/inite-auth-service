import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { AppOrgsGuard } from '../app-orgs.guard';
import { AppOrgsController, httpOf } from '../app-orgs.controller';
import { AppOrgRefusal } from '../app-orgs';
import { parseOrgInput } from '../app-orgs.input';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import type { PrismaService } from '../../prisma/prisma.service';
import { deriveClient, manifestProblems, type ClientManifest } from '../../clients/manifest';
import { loadManifests } from '../../clients/load';
import { prefixProblems } from '../../clients/org-prefixes';
import { FAMILY_DOMAINS } from '../../oauth/resource-registry';
import { dcrSupportedScopes, supportedScopes } from '../../oauth/oauth-scopes.registry';
import { EDU, SHOP, p2002, refusal, world } from './app-orgs.fixture';

/**
 * App orgs (issue #350, rules in app-orgs.ts): the org rows, who may call,
 * the answer shape, and the manifest field that grants it all. Members,
 * roles and invites: app-org-team.spec.ts.
 */

const input = { name: 'Sydney Training', tenantId: 'rto-1', active: true };

describe('app orgs: upsert and read', () => {
  it('creates the tenant org under the caller, with its id', async () => {
    const { svc, orgs } = world();
    const view = await svc.orgs.upsert(EDU, 'edu-sydney', input);
    expect(view).toEqual({
      id: orgs[0]!.id,
      slug: 'edu-sydney',
      name: 'Sydney Training',
      tenantId: 'rto-1',
      active: true,
    });
    expect(orgs[0]).toMatchObject({
      companyId: 'inite-education:rto-1',
      metadata: { app: { owner: 'inite-education', tenantId: 'rto-1' }, status: 'active' },
    });
  });

  it('is idempotent, renames, and keeps the org when the slug moves', async () => {
    const { svc, orgs } = world();
    const first = await svc.orgs.upsert(EDU, 'edu-sydney', input);
    expect(await svc.orgs.upsert(EDU, 'edu-sydney', input)).toEqual(first);
    const moved = await svc.orgs.upsert(EDU, 'edu-sydney-west', { ...input, name: 'West' });
    expect(moved).toMatchObject({ id: first.id, slug: 'edu-sydney-west', name: 'West' });
    expect(orgs).toHaveLength(1);
  });

  it('active: false is kept and read back', async () => {
    const { svc } = world();
    await svc.orgs.upsert(EDU, 'edu-sydney', { ...input, active: false });
    expect((await svc.orgs.get(EDU, 'edu-sydney')).active).toBe(false);
  });

  it("lists and reads the caller's own orgs only; another's is 404", async () => {
    const { svc } = world({
      orgs: [{ id: 'x', companyId: 'co_real', slug: 'edu-real', name: 'Real', metadata: null }],
    });
    await svc.orgs.upsert(EDU, 'edu-sydney', input);
    await svc.orgs.upsert(SHOP, 'shp-pizza', { ...input, tenantId: 't1' });
    expect((await svc.orgs.list(EDU)).map((o) => o.slug)).toEqual(['edu-sydney']);
    expect(await refusal(svc.orgs.get(EDU, 'shp-pizza'))).toEqual([404, 'org_not_found']);
    expect(await refusal(svc.orgs.get(EDU, 'edu-real'))).toEqual([404, 'org_not_found']);
  });

  it('a slug outside the prefix is 400; one held by any other org is 409, nothing written', async () => {
    const { svc, orgs } = world({
      orgs: [
        { id: 'x', companyId: 'co_real', slug: 'edu-real', name: 'Real', metadata: null },
        // A storefront org of the same client is not an app org.
        {
          id: 'y',
          companyId: 'inite-education:t9',
          slug: 'edu-shop',
          name: 'S',
          metadata: { customerLane: { owner: 'inite-education' } },
        },
      ],
    });
    expect(await refusal(svc.orgs.upsert(EDU, 'shp-x', input))).toEqual([400, 'invalid_slug']);
    expect(await refusal(svc.orgs.upsert(EDU, 'edu-', input))).toEqual([400, 'invalid_slug']);
    expect(await refusal(svc.orgs.upsert(EDU, 'edu-real', input))).toEqual([409, 'slug_taken']);
    expect(await refusal(svc.orgs.upsert(EDU, 'edu-shop', { ...input, tenantId: 't9' }))).toEqual([
      409,
      'slug_taken',
    ]);
    expect(orgs.map((o) => o.name)).toEqual(['Real', 'S']);
  });

  it('a race on the unique slug is 409, not 500', async () => {
    const { svc, prisma } = world();
    (prisma.organization as { create: jest.Mock }).create.mockRejectedValueOnce(p2002());
    expect(await refusal(svc.orgs.upsert(EDU, 'edu-sydney', input))).toEqual([409, 'slug_taken']);
  });

  it('audits every write and every refusal', async () => {
    const { svc, audit } = world();
    await svc.orgs.upsert(EDU, 'edu-sydney', input);
    await refusal(svc.orgs.upsert(EDU, 'shp-x', input));
    expect(audit.record.mock.calls.map(([e]) => [e.event, e.success, e.errorMessage])).toEqual([
      ['app_orgs.org_upsert', true, null],
      ['app_orgs.org_upsert', false, 'invalid_slug'],
    ]);
  });

  it('the body needs a name and a tenantId; active defaults to true', () => {
    expect(parseOrgInput({ name: ' A ', tenantId: 'x_1' })).toEqual({
      name: 'A',
      tenantId: 'x_1',
      active: true,
    });
    expect(() => parseOrgInput({ tenantId: 't' })).toThrow(AppOrgRefusal);
    expect(() => parseOrgInput({ name: 'A', tenantId: 'a:b' })).toThrow(AppOrgRefusal);
  });
});

describe('app orgs: who may call (AppOrgsGuard)', () => {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const bearer = (claims: object) => `Bearer ${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;
  const CLIENT = { clientId: 'inite-education', active: true, orgsPrefix: 'edu-' };
  const machine = (scope: string[]) => ({ kind: 'machine', scope: new Set(scope) });

  function run(user: unknown, client: unknown) {
    const req: Record<string, unknown> = {
      user,
      headers: { authorization: bearer({ client_id: 'inite-education' }) },
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockResolvedValue(true as never);
    const prisma = { oAuthClient: { findUnique: jest.fn(async () => client) } };
    return {
      req,
      result: new AppOrgsGuard(prisma as unknown as PrismaService).canActivate(context),
    };
  }

  afterEach(() => jest.restoreAllMocks());

  it('lets an active client with a prefix and the scope in, as itself', async () => {
    const { req, result } = run(machine(['orgs:manage']), CLIENT);
    await expect(result).resolves.toBe(true);
    expect(req.appOrgsCaller).toEqual({ clientId: 'inite-education', prefix: 'edu-' });
  });

  it('refuses a person token, even with the scope, and a machine token without it', async () => {
    for (const user of [
      { kind: 'user', scope: new Set(['orgs:manage']) },
      machine(['admin', 'customer-lane:orgs']),
    ]) {
      await expect(run(user, CLIENT).result).rejects.toMatchObject({
        status: 403,
        response: { error: 'insufficient_scope' },
      });
    }
  });

  it('refuses a client switched off, without a prefix, or unknown', async () => {
    for (const client of [{ ...CLIENT, active: false }, { ...CLIENT, orgsPrefix: null }, null]) {
      await expect(run(machine(['orgs:manage']), client).result).rejects.toMatchObject({
        status: 403,
        response: { error: 'unauthorized_client', code: 'unauthorized_client' },
      });
    }
  });
});

describe('app orgs: the controller answers {error, error_description, code}', () => {
  const ctl = (svc: object) => new AppOrgsController(svc as never, svc as never, svc as never);

  it('maps each refusal status', () => {
    for (const status of [400, 403, 404, 409, 410] as const) {
      const e = httpOf(new AppOrgRefusal(status, 'x_code', 'why')) as {
        getStatus(): number;
        getResponse(): unknown;
      };
      expect(e.getStatus()).toBe(status);
      expect(e.getResponse()).toEqual({
        error: 'x_code',
        error_description: 'why',
        code: 'x_code',
      });
    }
  });

  it('a bad body is 400 before the service is called; the slug is lowered', async () => {
    const svc = { upsert: jest.fn(async () => ({})) };
    const c = ctl(svc);
    await expect(c.upsert({ appOrgsCaller: EDU } as never, 'edu-x', {})).rejects.toMatchObject({
      status: 400,
    });
    expect(svc.upsert).not.toHaveBeenCalled();
    await c.upsert({ appOrgsCaller: EDU } as never, ' EDU-X ', { name: 'X', tenantId: 't' });
    expect(svc.upsert).toHaveBeenCalledWith(EDU, 'edu-x', {
      name: 'X',
      tenantId: 't',
      active: true,
    });
  });

  it('revoking an invite id that is not a UUID is 404, not a database error', async () => {
    const svc = { revoke: jest.fn() };
    await expect(
      ctl(svc).revoke({ appOrgsCaller: EDU } as never, 'edu-x', 'nope'),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'invite_not_found' },
    });
    expect(svc.revoke).not.toHaveBeenCalled();
  });
});

describe('app orgs: orgsPrefix in clients/<id>.json', () => {
  const edu: ClientManifest = {
    clientId: 'inite-education',
    name: 'edu',
    repo: 'inite-ai/x',
    origins: ['https://inite.education'],
    secret: { name: 'OAUTH_CLIENT_SECRET' },
  };
  const problems = (m: Partial<ClientManifest>) =>
    manifestProblems({ ...edu, ...m } as ClientManifest, 'inite-education.json', FAMILY_DOMAINS);

  it('derives the client_credentials grant and orgs:manage, lane or not', () => {
    const row = deriveClient({ ...edu, orgsPrefix: 'edu-' });
    expect(row.orgsPrefix).toBe('edu-');
    expect(row.allowedGrants).toEqual([
      'authorization_code',
      'refresh_token',
      'client_credentials',
    ]);
    expect(row.allowedScopes).toContain('orgs:manage');
    const none = deriveClient(edu);
    expect(none.orgsPrefix).toBeNull();
    expect(none.allowedScopes).not.toContain('orgs:manage');
  });

  it('refuses a malformed prefix, a listed orgs:manage, a machine client, and overlap with the storefront prefix', () => {
    expect(problems({ orgsPrefix: 'edu-' })).toEqual([]);
    expect(problems({ orgsPrefix: 'Edu' }).join()).toMatch(/orgsPrefix is lower-case/);
    expect(problems({ scopes: ['orgs:manage'] }).join()).toMatch(/comes from orgsPrefix/);
    expect(
      problems({ customerLane: true, customerLanePrefix: 'edu-', orgsPrefix: 'edu-' }).join(),
    ).toMatch(/must not overlap/);
    const machine = {
      clientId: 'svc-x',
      name: 's',
      kind: 'machine',
      scopes: ['a:b'],
      audiences: ['https://inite.ai'],
    } as ClientManifest;
    expect(
      manifestProblems({ ...machine, orgsPrefix: 'svc-' }, 'svc-x.json', FAMILY_DOMAINS).join(),
    ).toMatch(/no orgsPrefix/);
  });

  it("every prefix is one client's, exactly or by overlap, storefront prefixes included", () => {
    const shop = { clientId: 'inite-shop', customerLanePrefix: 'shop-' } as ClientManifest;
    expect(
      prefixProblems([shop, { clientId: 'a', orgsPrefix: 'shop-' } as ClientManifest]).join(),
    ).toMatch(/already inite-shop's/);
    expect(
      prefixProblems([shop, { clientId: 'a', orgsPrefix: 'shop-x-' } as ClientManifest]).join(),
    ).toMatch(/overlaps inite-shop's/);
    expect(prefixProblems([shop, { clientId: 'a', orgsPrefix: 'edu-' } as ClientManifest])).toEqual(
      [],
    );
    expect(() => loadManifests()).not.toThrow();
  });

  it('orgs:manage is never self-registered nor put on an org API key', () => {
    expect(dcrSupportedScopes()).not.toContain('orgs:manage');
    expect(supportedScopes()).not.toContain('orgs:manage');
  });
});
