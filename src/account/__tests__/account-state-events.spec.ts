import { apiKeyTable } from '../../organizations/membership-end.test-fixture';
import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as jose from 'jose';
import { AccountStateService } from '../account-state.service';
import { SsfEmitterService } from '../../ssf/ssf-emitter.service';
import { SetBuilderService } from '../../ssf/set-builder.service';
import { SsfDeliveryService } from '../../ssf/ssf-delivery.service';
import { CAEP_EVENTS } from '../../ssf/caep-event-types';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis.service';

/**
 * An operator's disable and enable reach the relying parties as security
 * events. A receiver (INITE Brain's is the reference: it polls, verifies the
 * SET against the JWKS and the issuer, takes the subject from `sub_id.sub`
 * and the event from the keys of `events`) ends what it issued to the person.
 */
const ISSUER = 'https://auth.test';
const ACCOUNT_DISABLED = 'https://schemas.openid.net/secevent/risc/event-type/account-disabled';
const ACCOUNT_ENABLED = 'https://schemas.openid.net/secevent/risc/event-type/account-enabled';
const id = '00000000-0000-4000-8000-000000000001';
const did = 'did:key:u1';
const active = { id, did, disabledAt: null, disabledReason: null, passwordHash: '$2a$10$x', lockoutUntil: null, failedLoginCount: 0 };

function accountPrisma(user: Record<string, unknown>) {
  return withChangeTransaction({
    user: { findUnique: jest.fn(async () => user), update: jest.fn(async () => user) },
    refreshToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
    magicLink: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    agent: { updateMany: jest.fn(async () => ({ count: 0 })) },
    apiKey: apiKeyTable(),
  });
}
const redis = { set: async () => undefined, get: async () => null, del: async () => undefined };

/** The transmitter is property-injected (account-state.service.ts). */
function withTransmitter(service: AccountStateService, ssf: unknown): AccountStateService {
  return Object.assign(service, { ssf });
}

function build(user: Record<string, unknown>, ssf?: { emit: jest.Mock }) {
  const audit = { record: jest.fn(async () => undefined), recordRow: jest.fn(async () => undefined) };
  const prisma = accountPrisma(user);
  const service = withTransmitter(new AccountStateService(prisma as never, redis as never, audit as never), ssf);
  return { service, prisma, audit };
}

describe('AccountStateService security events', () => {
  it('disable emits account-disabled for the DID, without the operator or their reason', async () => {
    const ssf = { emit: jest.fn(async () => undefined) };
    await build(active, ssf).service.disable(id, { actor: 'did:key:op', reason: 'fraud, ticket 4411' });

    expect(ssf.emit).toHaveBeenCalledTimes(1);
    expect(ssf.emit).toHaveBeenCalledWith({
      eventType: ACCOUNT_DISABLED,
      subject: did,
      claims: { reason: 'admin_disable' },
    });
  });

  it('a disable the server made by itself says so to the relying parties', async () => {
    const ssf = { emit: jest.fn(async () => undefined) };
    await build(active, ssf).service.disable(id, { actor: 'system:security-alerts', cause: 'auto_suspend' });
    expect(ssf.emit).toHaveBeenCalledWith({
      eventType: ACCOUNT_DISABLED,
      subject: did,
      claims: { reason: 'auto_suspend' },
    });
  });

  it('disable of an already disabled account emits again', async () => {
    const ssf = { emit: jest.fn(async () => undefined) };
    await build({ ...active, disabledAt: new Date() }, ssf).service.disable(id);
    expect(ssf.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: ACCOUNT_DISABLED, subject: did }));
  });

  it('enable emits account-enabled for the DID', async () => {
    const ssf = { emit: jest.fn(async () => undefined) };
    await build({ ...active, disabledAt: new Date() }, ssf).service.enable(id, { actor: 'did:key:op' });
    expect(ssf.emit).toHaveBeenCalledWith({
      eventType: ACCOUNT_ENABLED,
      subject: did,
      claims: { reason: 'admin_enable' },
    });
  });

  // A disabled account signs in nowhere: disabling the last superadmin would close the console.
  it('the last superadmin cannot be disabled, and nothing is written or emitted', async () => {
    const ssf = { emit: jest.fn(async () => undefined) };
    const holder = { ...active, emailVerified: true, metadata: { roles: ['superadmin'] } };
    const { service, prisma, audit } = build(holder, ssf);
    const count = jest.fn(async () => 0);
    Object.assign(prisma.user, { count });

    await expect(service.disable(id)).rejects.toThrow(/last superadmin/);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(ssf.emit).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(audit.recordRow).not.toHaveBeenCalled();

    count.mockResolvedValue(1 as never);
    await expect(service.disable(id)).resolves.toEqual({ disabledAt: expect.any(String) });
  });

  it('enable that is refused emits nothing', async () => {
    const ssf = { emit: jest.fn(async () => undefined) };
    await expect(build(active, ssf).service.enable(id)).rejects.toThrow('not disabled');
    expect(ssf.emit).not.toHaveBeenCalled();
  });

  it('a failing emission does not fail the disable, which is still audited', async () => {
    const ssf = { emit: jest.fn(async () => Promise.reject(new Error('stream store down'))) };
    const { service, prisma, audit } = build(active, ssf);

    await expect(service.disable(id)).resolves.toEqual({ disabledAt: expect.any(String) });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    expect(audit.recordRow).toHaveBeenCalledWith(expect.objectContaining({ event: 'admin.user.disabled' }));
  });

  it('works without a transmitter', async () => {
    await expect(build(active).service.disable(id)).resolves.toEqual({ disabledAt: expect.any(String) });
  });

  it('gets the transmitter from the container', async () => {
    const ssf = { emit: jest.fn(async () => undefined) };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AccountStateService,
        { provide: PrismaService, useValue: accountPrisma(active) },
        { provide: RedisService, useValue: redis },
        { provide: SsfEmitterService, useValue: ssf },
      ],
    }).compile();

    await moduleRef.get(AccountStateService).disable(id);
    expect(ssf.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: ACCOUNT_DISABLED, subject: did }));
  });

  it('the event names are the RISC ones', () => {
    expect(CAEP_EVENTS.accountDisabled).toBe(ACCOUNT_DISABLED);
    expect(CAEP_EVENTS.accountEnabled).toBe(ACCOUNT_ENABLED);
  });
});

describe('the account-disabled SET a poll receiver gets', () => {
  let privatePem: string;
  let publicKey: jose.CryptoKey;

  beforeAll(async () => {
    const pair = await jose.generateKeyPair('RS256', { extractable: true });
    privatePem = await jose.exportPKCS8(pair.privateKey);
    publicKey = pair.publicKey;
  });

  /** Streams and their queue in memory; the transmitter and the poll are the real ones. */
  function transmitter() {
    const queue: Array<Record<string, unknown>> = [];
    const stream = { id: 'stream-db-1', deliveryMethod: 'poll', pushEndpointUrl: null, pushAuthHeader: null, aud: ['brain'] };
    const prisma = {
      ssfStream: { findMany: jest.fn(async () => [stream]) },
      setDelivery: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: `d${queue.length + 1}`, status: 'pending', ...data };
          queue.push(row);
          return row;
        }),
        updateMany: jest.fn(async ({ where, data }: { where: { jti: { in: string[] } }; data: Record<string, unknown> }) => {
          const hit = queue.filter((d) => where.jti.in.includes(d.jti as string));
          hit.forEach((d) => Object.assign(d, data));
          return { count: hit.length };
        }),
        findMany: jest.fn(async () => queue.filter((d) => d.status === 'pending' || d.status === 'failed')),
      },
    };
    const env: Record<string, string> = { JWT_PRIVATE_KEY: privatePem, JWT_ISSUER: ISSUER };
    const config = { get: (k: string, d?: string) => env[k] ?? d } as unknown as ConfigService;
    const push = { deliver: jest.fn() };
    const emitter = new SsfEmitterService(prisma as never, new SetBuilderService(config), push as never);
    const delivery = new SsfDeliveryService(prisma as never, push as never);
    return { emitter, delivery, prisma, stream, push };
  }

  it('is queued for a global poll stream and reads as Brain reads it', async () => {
    const { emitter, delivery, prisma, stream, push } = transmitter();
    const service = withTransmitter(new AccountStateService(accountPrisma(active) as never, redis as never), emitter);

    await service.disable(id, { reason: 'incident' });

    // An operator's disable belongs to no one tenant: global streams hear it.
    const where = (prisma.ssfStream.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).toMatchObject({ status: 'enabled', companyId: null, eventsRequested: { has: ACCOUNT_DISABLED } });
    expect(push.deliver).not.toHaveBeenCalled();

    const sets = await delivery.poll(stream.id, [], 50);
    const [jti, setJwt] = Object.entries(sets)[0] as [string, string];

    // The receiver's own check: signature against the JWKS key, and the issuer.
    const { payload, protectedHeader } = await jose.jwtVerify(setJwt, publicKey, { issuer: ISSUER });
    expect(protectedHeader).toMatchObject({ alg: 'RS256', typ: 'secevent+jwt' });
    expect(payload.jti).toBe(jti);
    expect(payload.aud).toEqual(['brain']);
    expect(payload.sub_id).toEqual({ format: 'iss_sub', iss: ISSUER, sub: did });
    expect(payload.events).toEqual({ [ACCOUNT_DISABLED]: { reason: 'admin_disable' } });

    // Acked, it is not delivered again.
    expect(await delivery.poll(stream.id, [jti], 50)).toEqual({});
  });
});
