import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { OAuthClient } from '@prisma/client';
import { AdminAuditController } from '../admin-audit.controller';
import { AdminClientsController } from '../admin-clients.controller';
import { AdminController } from '../admin.controller';
import { SettingsAdminController } from '../settings-admin.controller';
import { admitMachineOperator } from '../machine-operator-admission';
import { OperatorClientGate } from '../operator-client-gate.service';
import { resolveAdminScope } from '../admin-scope';
import type { AuthenticatedUser, MachinePrincipal } from '../../auth/authenticated-user';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { OAuthM2mService } from '../../oauth/oauth-m2m.service';
import type { JwksService } from '../../common/jwks.service';
import {
  carriesOperatorClaims,
  machineGrantableScopes,
  operatorClientProblem,
} from '../../oauth/operator-client';
import { operatorGrant } from '../../oauth/operator-grant';
import { ADMIN_MACHINE_SCOPES } from '../../oauth/oauth-scopes.registry';

/**
 * A machine operator of this server is an explicit thing: a
 * first-party client_credentials client carrying the `machineOperator` mark,
 * admitted route by route through a granular scope, audited as the actor.
 * The properties guarded: the catch-all `admin` scope opens nothing for a
 * machine and is never issued to one; no write and no setting is reachable;
 * and the product scopes of existing machine clients are left alone.
 */
const row = (extra: Record<string, unknown> = {}) => ({
  clientId: 'ops-reporter',
  active: true,
  firstParty: true,
  machineOperator: true,
  allowedGrants: ['client_credentials'],
  allowedScopes: ['admin:clients:read', 'admin:users:read'],
  companyId: null,
  ...extra,
});
const principal = (scope: string[], extra: Partial<MachinePrincipal> = {}): MachinePrincipal => ({
  kind: 'machine',
  sub: 'ops-reporter',
  clientId: 'ops-reporter',
  audience: null,
  companyId: null,
  scope: new Set(scope),
  dynamicClient: false,
  delegated: false,
  ...extra,
});
const ctx = (ctrl: { prototype: object }, handler: string): ExecutionContext =>
  ({
    getHandler: () => (ctrl.prototype as Record<string, unknown>)[handler],
    getClass: () => ctrl,
    switchToHttp: () => ({
      getRequest: () => ({ method: 'GET', originalUrl: '/v1/admin/x?page=2', ip: '198.51.100.7', headers: {} }),
    }),
  }) as unknown as ExecutionContext;

function deps(client: unknown) {
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const prisma = { oAuthClient: { findUnique: jest.fn(async () => client) } };
  return { audit, prisma, both: { audit: audit as never, prisma: prisma as never } };
}

describe('a marked machine operator at the admin API', () => {
  const READS: Array<[string, { prototype: object }, string, string]> = [
    ['GET /admin/stats', AdminController, 'getStats', 'admin:stats:read'],
    ['GET /admin/users', AdminController, 'getAllUsers', 'admin:users:read'],
    ['GET /admin/users/:id', AdminController, 'getUserById', 'admin:users:read'],
    ['GET /admin/oauth-clients', AdminClientsController, 'getAllOAuthClients', 'admin:clients:read'],
    ['GET /admin/oauth-clients/:id', AdminClientsController, 'getOAuthClientById', 'admin:clients:read'],
    ['GET /admin/audit-log', AdminAuditController, 'getAuditLog', 'admin:audit:read'],
    ['GET /admin/audit-log/export', AdminAuditController, 'exportAuditLog', 'admin:audit:read'],
    ['GET /admin/settings', SettingsAdminController, 'list', 'admin:settings:read'],
  ];

  it.each(READS)('%s opens with %s, and the call is audited with the client as actor', async (_n, ctrl, h, scope) => {
    const d = deps(row({ allowedScopes: [scope] }));
    const user = principal([scope]);
    await admitMachineOperator(ctx(ctrl, h), user, d.both);
    expect(user.operatorClient).toEqual({ companyId: null });
    expect(resolveAdminScope(user)).toEqual({ kind: 'superadmin' });
    expect(d.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'admin.machine_operator',
        clientId: 'ops-reporter',
        sub: 'ops-reporter',
        scopes: [scope],
        success: true,
        metadata: { method: 'GET', path: '/v1/admin/x' },
      }),
    );
  });

  it.each(READS)('%s stays shut for another area’s scope and for the catch-all admin', async (_n, ctrl, h, scope) => {
    const other = ADMIN_MACHINE_SCOPES.filter((s) => s !== scope);
    const d = deps(row({ allowedScopes: [...other, 'admin'] }));
    await expect(admitMachineOperator(ctx(ctrl, h), principal([...other, 'admin']), d.both)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(d.audit.record).not.toHaveBeenCalled();
  });

  const WRITES: Array<[string, { prototype: object }, string]> = [
    ['PUT /admin/settings/:key (OPERATOR_REQUIRES_PASSKEY, lifetimes, limits)', SettingsAdminController, 'set'],
    ['DELETE /admin/settings/:key', SettingsAdminController, 'reset'],
    ['POST /admin/oauth-clients', AdminClientsController, 'createOAuthClient'],
    ['PUT /admin/oauth-clients/:id (its own mark and scopes too)', AdminClientsController, 'updateOAuthClient'],
    ['POST /admin/oauth-clients/:id/rotate-secret', AdminClientsController, 'rotateClientSecret'],
    ['DELETE /admin/oauth-clients/:id', AdminClientsController, 'deleteOAuthClient'],
    ['PUT /admin/users/:id/roles', AdminController, 'updateUserRoles'],
  ];
  it.each(WRITES)('%s: no scope opens it, every scope held at once', async (_n, ctrl, h) => {
    expect((ctrl.prototype as Record<string, unknown>)[h]).toBeInstanceOf(Function);
    const all = [...ADMIN_MACHINE_SCOPES, 'admin', 'scim:write'];
    const d = deps(row({ allowedScopes: all }));
    await expect(admitMachineOperator(ctx(ctrl, h), principal(all), d.both)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  const scope = 'admin:clients:read';
  const route = () => ctx(AdminClientsController, 'getAllOAuthClients');
  it.each([
    ['not marked', row({ machineOperator: false })],
    ['marked but not first-party', row({ firstParty: false })],
    ['deactivated', row({ active: false })],
    ['without the scope on its row (a token minted before it was taken away)', row({ allowedScopes: [] })],
    ['without the client_credentials grant', row({ allowedGrants: ['authorization_code'] })],
    ['self-registered, whatever its row says', row({ clientId: 'dcr_0123456789abcdef' })],
    ['gone', null],
  ])('refuses a client that is %s', async (_w, client) => {
    const d = deps(client);
    await expect(admitMachineOperator(route(), principal([scope]), d.both)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(d.audit.record).not.toHaveBeenCalled();
  });

  it('refuses a self-registered or exchanged principal before any lookup, and without an audit log', async () => {
    const d = deps(row());
    for (const extra of [{ dynamicClient: true }, { delegated: true }, { clientId: null }]) {
      await expect(admitMachineOperator(route(), principal([scope], extra), d.both)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
    expect(d.prisma.oAuthClient.findUnique).not.toHaveBeenCalled();
    await expect(
      admitMachineOperator(route(), principal([scope]), { prisma: d.prisma as never }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an action that cannot be recorded is not taken', async () => {
    const d = deps(row());
    d.audit.record.mockRejectedValue(new Error('audit store down'));
    await expect(admitMachineOperator(route(), principal([scope]), d.both)).rejects.toThrow('audit store down');
  });

  it('a company-bound operator client is scoped to its company, from the row', async () => {
    const d = deps(row({ companyId: 'co_acme' }));
    const user = principal([scope]);
    await admitMachineOperator(route(), user, d.both);
    expect(resolveAdminScope(user)).toEqual({ kind: 'scoped', companyId: 'co_acme' });
  });

  it('a scope string alone resolves to no admin scope', () => {
    expect(resolveAdminScope(principal(['admin', ...ADMIN_MACHINE_SCOPES]))).toBeNull();
  });
});

describe('what a client_credentials token may carry', () => {
  const jwt = new JwtService({ secret: 'test-only-signing-secret-of-32-chars!' });
  const m2m = new OAuthM2mService(
    jwt,
    { get: (_k: string, d?: string) => d ?? '' } as unknown as ConfigService,
    { isRs256Enabled: () => false } as unknown as JwksService,
    fakeSettings({}),
  );
  const client = (extra: Record<string, unknown>) =>
    ({
      clientId: 'svc',
      firstParty: true,
      machineOperator: false,
      allowedGrants: ['client_credentials'],
      allowedAudiences: ['brain'],
      companyId: null,
      ...extra,
    }) as unknown as OAuthClient;
  const issue = async (c: OAuthClient, requestedScope?: string) =>
    (await m2m.issueClientCredentialsToken({ client: c, requestedScope })).scope;

  // The product scopes of today's first-party machine clients: untouched.
  const FAMILIES: Array<[string, string[]]> = [
    ['inite-operator-brain', ['brain:retention', 'brain:forget']],
    ['brain-landing', ['brain:admin', 'brain:read_pii', 'brain:read', 'brain:write']],
    ['inite-education', ['orgs:manage']],
    ['inite-shop', ['customer-lane:orgs']],
    ['inite-ai', ['audit:handoff', 'roles:partner']],
    ['shop-brain', ['brain:tenants', 'brain:erase']],
    ['billing-service', ['billing:checkout', 'billing:commitments']],
  ];
  it.each(FAMILIES)('%s keeps its scopes on client_credentials, with no mark', async (clientId, scopes) => {
    const c = client({ clientId, allowedScopes: scopes });
    expect(operatorClientProblem(c)).toBeNull();
    expect(await issue(c)).toBe(scopes.join(' '));
    expect(await issue(c, scopes[0])).toBe(scopes[0]);
  });

  it.each(FAMILIES)('a self-registered client never gets %s’s scopes on client_credentials', async (_id, scopes) => {
    const dcr = client({ clientId: 'dcr_0123456789abcdef', firstParty: false, allowedScopes: scopes, allowedAudiences: [] });
    await expect(issue(dcr)).rejects.toBeInstanceOf(BadRequestException);
    await expect(issue(dcr, scopes[0])).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a self-registered client with no person behind it gets its wallet and billing account, nothing else', async () => {
    const dcr = client({
      clientId: 'dcr_0123456789abcdef',
      firstParty: true,
      machineOperator: true,
      allowedAudiences: [],
      allowedScopes: ['openid', 'wallet:pay', 'billing:account', 'brain:write', 'shop:write', 'admin', 'admin:users:read'],
    });
    expect(await issue(dcr)).toBe('openid wallet:pay billing:account');
  });

  it('the catch-all admin scope is never issued on client_credentials, marked or not', async () => {
    for (const machineOperator of [false, true]) {
      const c = client({ machineOperator, allowedScopes: ['admin', 'brain:read'] });
      expect(await issue(c)).toBe('brain:read');
      await expect(issue(c, 'admin')).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('the granular admin scopes and SCIM need the mark and a first-party client', () => {
    const scopes = ['admin:users:read', 'scim:write', 'brain:read'];
    expect(machineGrantableScopes(client({ allowedScopes: scopes }))).toEqual(['brain:read']);
    expect(machineGrantableScopes(client({ allowedScopes: scopes, machineOperator: true }))).toEqual(scopes);
    expect(machineGrantableScopes(client({ allowedScopes: scopes, machineOperator: true, firstParty: false }))).toEqual([
      'brain:read',
    ]);
  });
});

describe('writing a client row from the admin API', () => {
  const FRESH = { kind: 'user', userId: 'op', passkeyAt: new Date() } as unknown as AuthenticatedUser;
  const STALE = { kind: 'user', userId: 'op', passkeyAt: null } as unknown as AuthenticatedUser;
  const gate = (existing: unknown = null) =>
    new OperatorClientGate({ oAuthClient: { findUnique: async () => existing } } as never, fakeSettings({}));
  const cc = { allowedGrants: ['client_credentials'] };

  it('refuses admin on client_credentials, and granular scopes without the mark', async () => {
    await expect(gate().beforeWrite('svc', { ...cc, allowedScopes: ['admin'] }, FRESH)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      gate().beforeWrite('svc', { ...cc, allowedScopes: ['admin'], machineOperator: true }, FRESH),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      gate().beforeWrite('svc', { ...cc, allowedScopes: ['admin:users:read'] }, FRESH),
    ).rejects.toBeInstanceOf(BadRequestException);
    // An edit that adds the grant to a client already holding the scope is caught too.
    await expect(
      gate({ allowedScopes: ['scim:write'], allowedGrants: ['authorization_code'], firstParty: true }).beforeWrite('svc', cc, FRESH),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('either mark is turned on only from a fresh passkey session, whatever the passkey flag says', async () => {
    const marked = { ...cc, allowedScopes: ['admin:users:read'], machineOperator: true };
    await expect(gate().beforeWrite('svc', marked, STALE)).rejects.toMatchObject({
      response: { error: 'passkey_step_up_required' },
    });
    await expect(gate().beforeWrite('svc', marked, FRESH)).resolves.toBeUndefined();
    await expect(gate().beforeWrite('web', { operatorClaims: true }, STALE)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(gate().beforeWrite('web', { operatorClaims: true }, FRESH)).resolves.toBeUndefined();
    // An edit that leaves an existing mark as it is needs no ceremony.
    const existing = { allowedScopes: ['admin:users:read'], allowedGrants: ['client_credentials'], machineOperator: true, firstParty: true };
    await expect(gate(existing).beforeWrite('svc', { allowedScopes: ['admin:users:read', 'brain:read'] }, STALE)).resolves.toBeUndefined();
  });

  it('never a self-registered client, a third-party machine, a public or device client', async () => {
    for (const data of [{ machineOperator: true }, { operatorClaims: true }]) {
      await expect(gate().beforeWrite('dcr_0123456789abcdef', data, FRESH)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(gate().beforeWrite('svc', { machineOperator: true, firstParty: false }, FRESH)).rejects.toBeInstanceOf(BadRequestException);
    await expect(gate().beforeWrite('cli', { operatorClaims: true, tokenEndpointAuthMethod: 'none' }, FRESH)).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      gate().beforeWrite('cli', { operatorClaims: true, allowedGrants: ['urn:ietf:params:oauth:grant-type:device_code'] }, FRESH),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a machine never writes a client', async () => {
    const machine = principal(['admin:clients:read']);
    machine.operatorClient = { companyId: null };
    await expect(gate().beforeWrite('svc', { allowedScopes: ['openid'] }, machine)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('an operator’s power travels only through a marked client', () => {
  const op = { metadata: { roles: ['user', 'admin', 'superadmin'], isSuperadmin: true } };
  const isOperator = (u: { metadata?: unknown }) =>
    Array.isArray((u.metadata as { roles?: string[] })?.roles) &&
    (u.metadata as { roles: string[] }).roles.includes('superadmin');

  it('unmarked client: the grant is an ordinary user’s, with the passkey rule on or off', () => {
    for (const env of [{}, { OPERATOR_REQUIRES_PASSKEY: 'true' }]) {
      const fresh = { amr: ['fido'], passkeyAt: new Date() };
      expect(isOperator(operatorGrant(fakeSettings(env), op, { authn: fresh, clientCarries: false }).user)).toBe(false);
      expect(isOperator(operatorGrant(fakeSettings(env), op, { authn: fresh, clientCarries: true }).user)).toBe(true);
    }
  });

  it('which clients carry: marked, not self-registered, without the device grant', () => {
    expect(carriesOperatorClaims({ clientId: 'inite-rent', operatorClaims: true, allowedGrants: ['authorization_code'] })).toBe(true);
    expect(carriesOperatorClaims({ clientId: 'inite-rent', operatorClaims: false })).toBe(false);
    expect(carriesOperatorClaims({ clientId: 'dcr_0123456789abcdef', operatorClaims: true })).toBe(false);
    expect(
      carriesOperatorClaims({
        clientId: 'inite-cli',
        operatorClaims: true,
        allowedGrants: ['urn:ietf:params:oauth:grant-type:device_code'],
      }),
    ).toBe(false);
    expect(carriesOperatorClaims(null)).toBe(false);
  });
});
