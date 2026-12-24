import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { admitMachineOperator } from '../../admin/machine-operator-admission';
import { AdminClientsController } from '../../admin/admin-clients.controller';
import { AppOrgsGuard } from '../../app-orgs/app-orgs.guard';
import type { AuthService } from '../../auth/auth.service';
import type { MachinePrincipal } from '../../auth/authenticated-user';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { JwtStrategy } from '../../auth/strategies/jwt.strategy';
import type { JwksService } from '../../common/jwks.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { StorefrontOrgsGuard } from '../../customer-lane/storefront-orgs.guard';
import type { PrismaService } from '../../prisma/prisma.service';
import { ScimGuard } from '../../scim/scim.guard';
import { PartnerRoleGuard } from '../../service-roles/partner-role.guard';
import { AgentsService } from '../agents.service';
import { OAuthSessionController } from '../oauth-session.controller';

/**
 * Access tokens are signed and live to their expiry: suspending a client
 * cannot recall the ones already issued. What this server can do is refuse
 * them wherever it is itself the resource and reads the client's row, and
 * say so to anyone who asks. Each case below admits the token while the
 * client is in service and refuses the same token once it is suspended.
 */
const SUSPENDED = { suspendedAt: new Date('2026-12-01T00:00:00Z') };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const bearer = (clientId: string) => `Bearer ${b64({ alg: 'RS256' })}.${b64({ client_id: clientId })}.sig`;
const prismaWith = (row: unknown) =>
  ({ oAuthClient: { findUnique: jest.fn(async () => row) } }) as unknown as PrismaService;
const machine = (clientId: string, scope: string[]) => ({ kind: 'machine', clientId, scope: new Set(scope) });
const http = (req: Record<string, unknown>): ExecutionContext =>
  ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;

describe('the machine doors of this server and a suspended client', () => {
  beforeEach(() => {
    // The token itself is valid: signature, expiry and audience are not what is tested.
    jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockResolvedValue(true as never);
  });
  afterEach(() => jest.restoreAllMocks());

  const doors: Array<[string, Record<string, unknown>, (row: unknown) => Promise<unknown>]> = [
    [
      'SCIM provisioning',
      { clientId: 'scim-sync', active: true, firstParty: true, machineOperator: true },
      (row) =>
        new ScimGuard(fakeSettings({ SCIM_ENABLED: 'true' }), prismaWith(row) as never).canActivate(
          http({ method: 'GET', user: machine('scim-sync', ['scim:read']) }),
        ),
    ],
    [
      'the partner role',
      { clientId: 'inite-ai', active: true, allowedScopes: ['roles:partner'] },
      (row) =>
        new PartnerRoleGuard(prismaWith(row)).canActivate(
          http({ user: machine('inite-ai', ['roles:partner']), headers: { authorization: bearer('inite-ai') } }),
        ),
    ],
    [
      'app organisations',
      { clientId: 'inite-education', active: true, orgsPrefix: 'edu-' },
      (row) =>
        new AppOrgsGuard(prismaWith(row)).canActivate(
          http({
            user: machine('inite-education', ['orgs:manage']),
            headers: { authorization: bearer('inite-education') },
          }),
        ),
    ],
    [
      'storefront organisations',
      { clientId: 'inite-shop', active: true, customerLane: true, customerLanePrefix: 'shop-' },
      (row) =>
        new StorefrontOrgsGuard(prismaWith(row)).canActivate(
          http({
            user: machine('inite-shop', ['customer-lane:orgs']),
            headers: { authorization: bearer('inite-shop') },
          }),
        ),
    ],
  ];

  it.each(doors)('%s: the client’s token is admitted in service and refused once suspended', async (_n, row, call) => {
    await expect(call({ ...row, suspendedAt: null })).resolves.toBe(true);
    await expect(call({ ...row, ...SUSPENDED })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('the admin API: a marked machine operator is refused once suspended, and nothing is audited as done', async () => {
    const row = {
      clientId: 'ops-reporter',
      active: true,
      suspendedAt: null,
      firstParty: true,
      machineOperator: true,
      allowedGrants: ['client_credentials'],
      allowedScopes: ['admin:clients:read'],
      companyId: null,
    };
    const context = {
      getHandler: () => AdminClientsController.prototype.getAllOAuthClients,
      getClass: () => AdminClientsController,
      switchToHttp: () => ({ getRequest: () => ({ method: 'GET', originalUrl: '/v1/admin/oauth-clients', headers: {} }) }),
    } as unknown as ExecutionContext;
    const principal = (): MachinePrincipal => ({
      kind: 'machine',
      sub: 'ops-reporter',
      clientId: 'ops-reporter',
      audience: null,
      companyId: null,
      scope: new Set(['admin:clients:read']),
      dynamicClient: false,
      delegated: false,
    });
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    await expect(
      admitMachineOperator(context, principal(), { prisma: prismaWith(row), audit: audit as never }),
    ).resolves.toBeUndefined();
    audit.record.mockClear();
    await expect(
      admitMachineOperator(context, principal(), { prisma: prismaWith({ ...row, ...SUSPENDED }), audit: audit as never }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('a person’s access token issued to a suspended client', () => {
  const ISSUER = 'https://auth.example';
  const person = { id: 'u1', did: 'did:x:u1', email: 'p@x', metadata: {} };
  const config = {
    get: (k: string, d?: string) =>
      ({ JWT_SECRET: 'test-only-secret', JWT_ISSUER: ISSUER, NODE_ENV: 'test' } as Record<string, string>)[k] ?? d,
  } as unknown as ConfigService;
  const strategy = (row: unknown) =>
    new JwtStrategy(
      { validateUser: async () => person } as unknown as AuthService,
      config,
      {} as JwksService,
      fakeSettings({}),
      prismaWith(row) as never,
    );
  const token = {
    sub: person.did,
    userId: 'u1',
    client_id: 'inite-rent',
    aud: ['inite-rent', ISSUER],
    scope: 'openid',
    iat: Math.floor(Date.now() / 1000),
  };
  const BEARER = { headers: { authorization: 'Bearer t' } } as never;

  it('is no longer a credential at this server’s own routes (resource = the issuer)', async () => {
    const firstParty = { active: true, firstParty: true };
    await expect(strategy({ ...firstParty, suspendedAt: null }).validate(BEARER, token)).resolves.toMatchObject({
      authResource: true,
    });
    await expect(strategy({ ...firstParty, ...SUSPENDED }).validate(BEARER, token)).resolves.toMatchObject({
      authResource: false,
    });
  });

  it('reads nothing at GET /oauth/userinfo', async () => {
    const getUserInfo = jest.fn(async () => ({ sub: person.did }));
    const controller = (suspended: boolean) =>
      new OAuthSessionController(
        { getUserInfo } as never,
        { isClientSuspended: jest.fn(async () => suspended) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
    const principal = { kind: 'user', userId: 'u1', clientId: 'partner-app', scope: new Set(['openid']) } as never;
    await expect(controller(false).userinfo(principal)).resolves.toEqual({ sub: person.did });
    getUserInfo.mockClear();
    await expect(controller(true).userinfo(principal)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(getUserInfo).not.toHaveBeenCalled();
  });
});

describe('a self-registered agent whose client is suspended', () => {
  it('has a DID document that says deactivated, for any resource that resolves it', async () => {
    const id = `dcr_${'0123456789abcdef'.repeat(2)}`;
    const row = {
      clientId: id,
      active: true,
      suspendedAt: null,
      companyId: null,
      allowedGrants: ['client_credentials'],
      tokenEndpointAuthMethod: 'client_secret_post',
      jwks: null,
    };
    const config = { get: (_k: string, d?: string) => d } as unknown as ConfigService;
    const live = await new AgentsService(prismaWith(row), config).document(id);
    expect(live).toMatchObject({ deactivated: false });
    const held = await new AgentsService(prismaWith({ ...row, ...SUSPENDED }), config).document(id);
    expect(held).toMatchObject({ deactivated: true });
  });
});
