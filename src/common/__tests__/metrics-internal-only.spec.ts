import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { MACHINE_ONLY_SCOPES, userScope } from '../../oauth/admin-scopes';
import { METRICS_SCOPE, dcrSupportedScopes, supportedScopes } from '../../oauth/oauth-scopes.registry';
import { machineGrantableScopes, operatorClientProblem } from '../../oauth/operator-client';
import { cameThroughProxy, MetricsScrapeGuard } from '../metrics-scrape.guard';

/**
 * /metrics served Prometheus metrics to anyone on the API host (family
 * security baseline H11). It is answered to the scraper only, and the
 * scraper proves who it is with a token: where a request came from is not
 * a proof.
 */
describe('/metrics is answered to a machine holding metrics:read', () => {
  const machine = (scope: string[], extra: Record<string, unknown> = {}) => ({
    kind: 'machine',
    clientId: 'inite-monitoring',
    scope: new Set(scope),
    ...extra,
  });

  /** `user` is what the bearer check would put on the request; null is "no valid token". */
  function scrape(user: unknown, headers: Record<string, string> = {}) {
    const req = { headers: { host: 'inite-auth-service:3002', ...headers }, user: undefined as unknown };
    const bearer = jest
      .spyOn(AuthGuard('jwt').prototype as { canActivate: () => Promise<boolean> }, 'canActivate')
      .mockImplementation(async () => {
        if (!user) throw Object.assign(new Error('Unauthorized'), { status: 401 });
        req.user = user;
        return true;
      });
    const context = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => scrape,
      getClass: () => MetricsScrapeGuard,
    } as unknown as ExecutionContext;
    return { answer: new MetricsScrapeGuard().canActivate(context), bearer };
  }

  afterEach(() => jest.restoreAllMocks());

  it('admits the scraper', async () => {
    await expect(scrape(machine([METRICS_SCOPE])).answer).resolves.toBe(true);
  });

  it('refuses a caller on the container network that has no token', async () => {
    await expect(scrape(null).answer).rejects.toMatchObject({ status: 401 });
  });

  it('refuses a machine without the scope, whatever else it holds', async () => {
    for (const scope of [[], ['admin'], ['admin:stats:read', 'scim:write'], ['metrics:write']]) {
      await expect(scrape(machine(scope)).answer).rejects.toMatchObject({ status: 403 });
    }
  });

  it('refuses a self-registered client and an exchanged token that carry the scope', async () => {
    await expect(
      scrape(machine([METRICS_SCOPE], { dynamicClient: true })).answer,
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      scrape(machine([METRICS_SCOPE], { delegated: true })).answer,
    ).rejects.toMatchObject({ status: 403 });
  });

  it('refuses a person, an operator included', async () => {
    const operator = {
      kind: 'user',
      userId: 'u1',
      tokenUse: 'session',
      metadata: { roles: ['superadmin'] },
      scope: new Set([METRICS_SCOPE, 'admin']),
    };
    await expect(scrape(operator).answer).rejects.toMatchObject({ status: 403 });
  });

  it.each(['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'cf-connecting-ip'])(
    'answers 404 to a request carrying %s, before it looks at any token',
    async (h) => {
      expect(cameThroughProxy({ headers: { [h]: '203.0.113.7' } })).toBe(true);
      const { answer, bearer } = scrape(machine([METRICS_SCOPE]), { [h]: '203.0.113.7' });
      await expect(answer).rejects.toMatchObject({ status: 404 });
      expect(bearer).not.toHaveBeenCalled();
    },
  );

  it('the auth.inite.ai path router does not route /metrics', () => {
    const text = readFileSync(join(__dirname, '../../../deploy/docker-compose.prod.yml'), 'utf8');
    // The router's name carries the deploy's SWAP_ID suffix (docs/DEPLOY.md).
    const rule = text.split('\n').find((l) => /routers\.auth-api-path-[^.]*\.rule=/.test(l)) ?? '';
    expect(rule).not.toBe('');
    expect(rule).not.toContain('/metrics');
  });
});

describe('who can be issued metrics:read', () => {
  const client = (extra: Record<string, unknown>) => ({
    clientId: 'inite-monitoring',
    allowedScopes: [METRICS_SCOPE],
    allowedGrants: ['client_credentials'],
    firstParty: true,
    ...extra,
  });

  it('a first-party client an operator marked as a machine operator, and nobody else', () => {
    expect(machineGrantableScopes(client({ machineOperator: true }))).toEqual([METRICS_SCOPE]);
    expect(machineGrantableScopes(client({ machineOperator: false }))).toEqual([]);
    expect(machineGrantableScopes(client({ machineOperator: true, firstParty: false }))).toEqual([]);
    expect(
      machineGrantableScopes(client({ clientId: 'dcr_0123456789abcdef', machineOperator: true })),
    ).toEqual([]);
    expect(operatorClientProblem(client({ machineOperator: false }))).toMatch(/needs machineOperator/);
    expect(operatorClientProblem(client({ machineOperator: true }))).toBeNull();
  });

  it('never a person, and it is neither advertised nor open to self-registration', () => {
    expect(MACHINE_ONLY_SCOPES).toContain(METRICS_SCOPE);
    const operator = { user: { metadata: { roles: ['superadmin'] } }, orgRole: 'owner' };
    expect(userScope(`openid ${METRICS_SCOPE}`, operator).split(' ')).not.toContain(METRICS_SCOPE);
    expect(supportedScopes()).not.toContain(METRICS_SCOPE);
    expect(dcrSupportedScopes()).not.toContain(METRICS_SCOPE);
  });
});
