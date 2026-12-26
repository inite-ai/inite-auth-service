import { HttpException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as speakeasy from 'speakeasy';
import { FieldCrypto } from '../../common/field-crypto';
import type { RedisService } from '../../common/redis.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { IdentityMfaService } from '../identity-mfa.service';
import { SECOND_FACTOR_TRIES, SecondFactorService } from '../second-factor.service';

jest.mock('bcryptjs', () => {
  const actual = jest.requireActual<typeof import('bcryptjs')>('bcryptjs');
  // The cost is not what is under test: the lowest keeps the suite quick.
  return {
    ...actual,
    hashSync: jest.fn(actual.hashSync),
    hash: jest.fn((value: string) => actual.hash(value, 4)),
  };
});

const USER = '22222222-2222-4222-8222-222222222222';
const SECRET = speakeasy.generateSecret({ length: 20 }).base32;
const NOW = 1_800_000_000_000;

function fakeRedis() {
  const values = new Map<string, { value: string; until: number }>();
  const live = (key: string) => {
    const entry = values.get(key);
    if (entry && entry.until <= Date.now()) values.delete(key);
    return values.get(key);
  };
  const put = (key: string, value: string, ttl: number) =>
    void values.set(key, { value, until: Date.now() + ttl * 1000 });
  return {
    values,
    get: async (key: string) => live(key)?.value ?? null,
    set: async (key: string, value: string, ttl: number) => put(key, value, ttl),
    del: async (key: string) => void values.delete(key),
    setIfAbsent: async (key: string, value: string, ttl: number) => {
      if (live(key)) return false;
      put(key, value, ttl);
      return true;
    },
    incrWithTtl: async (key: string, ttl: number) => {
      const next = Number(live(key)?.value ?? 0) + 1;
      put(key, String(next), ttl);
      return next;
    },
  };
}

function setup(twoFactorEnabled: boolean) {
  const row = {
    id: USER,
    passwordHash: null as string | null,
    twoFactorSecret: SECRET as string | null,
    twoFactorEnabled,
    metadata: { backupCodes: [] as string[] },
  };
  const db = {
    user: {
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: { data: object }) => void Object.assign(row, data)),
    },
    $executeRaw: jest.fn(async () => 1),
  };
  const redis = fakeRedis();
  const crypto = { decrypt: (v: string) => v, encrypt: (v: string) => v } as FieldCrypto;
  const secondFactor = new SecondFactorService(
    db as unknown as PrismaService,
    redis as unknown as RedisService,
    crypto,
  );
  const mfa = new IdentityMfaService(
    db as unknown as PrismaService,
    {} as never,
    crypto,
    secondFactor,
  );
  return { row, db, redis, secondFactor, mfa };
}

const codeAt = (steps = 0): string =>
  speakeasy.totp({ secret: SECRET, encoding: 'base32', time: Date.now() / 1000 + steps * 30 });
const wrongCode = (): string => {
  const right = [-2, -1, 0, 1, 2].map(codeAt);
  let n = 0;
  while (right.includes(String(n).padStart(6, '0'))) n += 1;
  return String(n).padStart(6, '0');
};
const statusOf = async (attempt: Promise<unknown>): Promise<number | 'ok'> =>
  attempt.then(
    () => 'ok' as const,
    (e: unknown) => (e as HttpException).getStatus(),
  );

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(NOW);
  jest.spyOn(FieldCrypto, 'isEncrypted').mockReturnValue(true);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('turning two-factor on', () => {
  it('takes the code once: it does not also complete a sign-in', async () => {
    const { mfa, row, secondFactor } = setup(false);
    const code = codeAt();
    const enabled = await mfa.enable2FA(USER, code);
    expect(enabled.backupCodes).toHaveLength(10);
    expect(row.twoFactorEnabled).toBe(true);

    expect(await statusOf(secondFactor.verify(USER, code))).toBe(400);
    // The next code on the screen does.
    await expect(secondFactor.verify(USER, codeAt(1))).resolves.toBe('totp');
  });

  it('counts wrong codes against the account and holds it, a right code included', async () => {
    const { mfa, row } = setup(false);
    for (let i = 0; i < SECOND_FACTOR_TRIES; i += 1) {
      expect(await statusOf(mfa.enable2FA(USER, wrongCode()))).toBe(400);
    }
    expect(await statusOf(mfa.enable2FA(USER, codeAt()))).toBe(429);
    expect(row.twoFactorEnabled).toBe(false);
  });

  it('does not take a recovery-code shape for the authenticator code', async () => {
    const { mfa } = setup(false);
    expect(await statusOf(mfa.enable2FA(USER, 'ABCD1234'))).toBe(400);
  });

  it('hashes the recovery codes without holding the event loop', async () => {
    const { mfa } = setup(false);
    await mfa.enable2FA(USER, codeAt());
    await mfa.regenerateBackupCodes(USER, '');
    expect(bcrypt.hash).toHaveBeenCalledTimes(20);
    expect(bcrypt.hashSync).not.toHaveBeenCalled();
  });
});

describe('turning two-factor off', () => {
  it('refuses a code that already completed a sign-in', async () => {
    const { mfa, row, secondFactor } = setup(true);
    const code = codeAt();
    await secondFactor.verify(USER, code);
    expect(await statusOf(mfa.disable2FA(USER, code, ''))).toBe(400);
    expect(row.twoFactorEnabled).toBe(true);
  });

  it('is held with the account after five wrong codes', async () => {
    const { mfa, row } = setup(true);
    for (let i = 0; i < SECOND_FACTOR_TRIES; i += 1) {
      expect(await statusOf(mfa.disable2FA(USER, wrongCode(), ''))).toBe(400);
    }
    expect(await statusOf(mfa.disable2FA(USER, codeAt(), ''))).toBe(429);
    expect(row.twoFactorEnabled).toBe(true);
  });

  it('leaves nothing remembered against the factor enrolled next', async () => {
    const { mfa, row, redis } = setup(true);
    await mfa.disable2FA(USER, codeAt(), '');
    expect(row).toMatchObject({ twoFactorEnabled: false, twoFactorSecret: null });
    expect([...redis.values.keys()].filter((k) => k.includes(USER))).toEqual([]);

    // Enrolling again within the same half minute works.
    row.twoFactorSecret = SECRET;
    await expect(mfa.enable2FA(USER, codeAt())).resolves.toMatchObject({ success: true });
  });
});
