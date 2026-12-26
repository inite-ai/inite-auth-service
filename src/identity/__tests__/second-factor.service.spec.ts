import { HttpException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as speakeasy from 'speakeasy';
import { FieldCrypto } from '../../common/field-crypto';
import type { RedisService } from '../../common/redis.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { refusalMark } from '../../common/problem/refusal';
import {
  SECOND_FACTOR_HOLD_SECONDS,
  SECOND_FACTOR_TRIES,
  SecondFactorService,
} from '../second-factor.service';

jest.mock('bcryptjs', () => {
  const actual = jest.requireActual<typeof import('bcryptjs')>('bcryptjs');
  return { ...actual, compareSync: jest.fn(actual.compareSync) };
});

const USER = '11111111-1111-4111-8111-111111111111';
const SECRET = speakeasy.generateSecret({ length: 20 }).base32;
const NOW = 1_800_000_000_000;

/** Redis as the service uses it: values with an expiry, one conditional set, one counter. */
function fakeRedis() {
  const values = new Map<string, { value: string; until: number }>();
  const live = (key: string) => {
    const entry = values.get(key);
    if (entry && entry.until <= Date.now()) values.delete(key);
    return values.get(key);
  };
  return {
    values,
    get: jest.fn(async (key: string) => live(key)?.value ?? null),
    set: jest.fn(async (key: string, value: string, ttl: number) => {
      values.set(key, { value, until: Date.now() + ttl * 1000 });
    }),
    del: jest.fn(async (key: string) => void values.delete(key)),
    setIfAbsent: jest.fn(async (key: string, value: string, ttl: number) => {
      if (live(key)) return false;
      values.set(key, { value, until: Date.now() + ttl * 1000 });
      return true;
    }),
    incrWithTtl: jest.fn(async (key: string, ttl: number) => {
      const entry = live(key);
      const next = Number(entry?.value ?? 0) + 1;
      values.set(key, { value: String(next), until: entry?.until ?? Date.now() + ttl * 1000 });
      return next;
    }),
  };
}

/** One account row. The raw UPDATE removes a recovery hash only while the row still holds it. */
function fakeDb(row: {
  twoFactorEnabled: boolean;
  twoFactorSecret: string | null;
  backupCodes: string[];
}) {
  return {
    row,
    user: {
      findUnique: jest.fn(async () => ({
        id: USER,
        twoFactorEnabled: row.twoFactorEnabled,
        twoFactorSecret: row.twoFactorSecret,
        metadata: { backupCodes: [...row.backupCodes], isAdmin: true },
      })),
      update: jest.fn(async ({ data }: { data: { twoFactorSecret: string } }) => {
        row.twoFactorSecret = data.twoFactorSecret;
      }),
    },
    $executeRaw: jest.fn(async (query: { values: unknown[] }) => {
      const hash = query.values.find((v) => typeof v === 'string' && v.startsWith('$2')) as string;
      const at = row.backupCodes.indexOf(hash);
      if (at < 0) return 0;
      row.backupCodes.splice(at, 1);
      return 1;
    }),
  };
}

const crypto = {
  decrypt: (v: string) => v,
  encrypt: (v: string) => `enc:${v}`,
} as unknown as FieldCrypto;

function setup(
  over: Partial<{
    twoFactorEnabled: boolean;
    twoFactorSecret: string | null;
    backupCodes: string[];
  }> = {},
) {
  const redis = fakeRedis();
  const db = fakeDb({ twoFactorEnabled: true, twoFactorSecret: SECRET, backupCodes: [], ...over });
  const service = new SecondFactorService(
    db as unknown as PrismaService,
    redis as unknown as RedisService,
    crypto,
  );
  return { redis, db, service };
}

/** The code the authenticator shows `steps` time steps from now. */
const codeAt = (steps = 0): string =>
  speakeasy.totp({ secret: SECRET, encoding: 'base32', time: Date.now() / 1000 + steps * 30 });

const wrongCodeFor = (right: string[]): string => {
  let n = 0;
  while (right.includes(String(n).padStart(6, '0'))) n += 1;
  return String(n).padStart(6, '0');
};
const WINDOW = () => [-2, -1, 0, 1, 2].map(codeAt);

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
});

describe('an authenticator code is accepted once', () => {
  it('accepts the current code and says it was the app', async () => {
    const { service } = setup();
    await expect(service.verify(USER, codeAt())).resolves.toBe('totp');
  });

  it('refuses the same code a second time (RFC 6238 §5.2)', async () => {
    const { service } = setup();
    const code = codeAt();
    await service.verify(USER, code);
    const again = service.verify(USER, code);
    await expect(again).rejects.toMatchObject({ status: 400 });
    expect(refusalMark(await again.catch((e: unknown) => e))).toEqual({
      code: 'invalid_code',
      reason: 'second_factor_failed',
    });
  });

  it('refuses a code of a step before the one already accepted', async () => {
    const { service } = setup();
    await service.verify(USER, codeAt(1));
    expect(await statusOf(service.verify(USER, codeAt(0)))).toBe(400);
    expect(await statusOf(service.verify(USER, codeAt(-1)))).toBe(400);
  });

  it('accepts the next step after an accepted one', async () => {
    const { service } = setup();
    await service.verify(USER, codeAt(0));
    jest.setSystemTime(NOW + 30_000);
    await expect(service.verify(USER, codeAt(0))).resolves.toBe('totp');
  });

  it('lets one of two requests carrying the same code through', async () => {
    const { service } = setup();
    const code = codeAt();
    const outcomes = await Promise.all([
      statusOf(service.verify(USER, code)),
      statusOf(service.verify(USER, code)),
    ]);
    expect(outcomes.sort()).toEqual([400, 'ok']);
  });

  it('refuses an account without two-factor, and counts nothing against it', async () => {
    const { service, redis } = setup({ twoFactorEnabled: false });
    expect(await statusOf(service.verify(USER, codeAt()))).toBe(400);
    expect(redis.incrWithTtl).not.toHaveBeenCalled();
  });

  it('re-writes a secret stored before encryption once its code is accepted', async () => {
    jest.spyOn(FieldCrypto, 'isEncrypted').mockReturnValue(false);
    const { service, db } = setup();
    await service.verify(USER, codeAt());
    expect(db.row.twoFactorSecret).toBe(`enc:${SECRET}`);
  });
});

describe('a backup code is consumed by one conditional write', () => {
  const codes = ['AAAA1111', 'BBBB2222'];
  const hashes = codes.map((c) => bcrypt.hashSync(c, 4));

  it('accepts a stored code in any letter case and removes only that one', async () => {
    const { service, db } = setup({ backupCodes: [...hashes] });
    await expect(service.verify(USER, 'aaaa-1111')).resolves.toBe('backup-code');
    expect(db.row.backupCodes).toEqual([hashes[1]]);
  });

  it('refuses a code that was used', async () => {
    const { service } = setup({ backupCodes: [...hashes] });
    await service.verify(USER, codes[0]!);
    expect(await statusOf(service.verify(USER, codes[0]!))).toBe(400);
  });

  it('lets exactly one of two concurrent requests with the same code through', async () => {
    const { service, db } = setup({ backupCodes: [...hashes] });
    const outcomes = await Promise.all([
      statusOf(service.verify(USER, codes[0]!)),
      statusOf(service.verify(USER, codes[0]!)),
    ]);
    expect(outcomes.sort()).toEqual([400, 'ok']);
    expect(db.$executeRaw).toHaveBeenCalledTimes(2);
    expect(db.row.backupCodes).toEqual([hashes[1]]);
  });

  it('compares without the synchronous bcrypt call', async () => {
    const { service } = setup({ backupCodes: [...hashes] });
    (bcrypt.compareSync as jest.Mock).mockClear();
    await service.verify(USER, codes[1]!);
    expect(bcrypt.compareSync).not.toHaveBeenCalled();
  });

  it('works for an account whose secret is gone', async () => {
    const { service } = setup({ twoFactorSecret: null, backupCodes: [...hashes] });
    await expect(service.verify(USER, codes[0]!)).resolves.toBe('backup-code');
  });
});

describe('wrong codes are counted per account, with a hold that grows', () => {
  it('holds the account after the fifth wrong code in a row, for a minute', async () => {
    const { service } = setup();
    const wrong = wrongCodeFor(WINDOW());
    for (let i = 0; i < SECOND_FACTOR_TRIES; i += 1) {
      expect(await statusOf(service.verify(USER, wrong))).toBe(400);
    }
    const held = service.verify(USER, codeAt());
    await expect(held).rejects.toMatchObject({ status: 429 });
    const body = ((await held.catch((e: unknown) => e)) as HttpException).getResponse();
    expect(body).toMatchObject({
      error: 'second_factor_locked',
      retry_after: SECOND_FACTOR_HOLD_SECONDS[0],
    });
  });

  it('does not read a right code while the account is held', async () => {
    const { service, db } = setup();
    const wrong = wrongCodeFor(WINDOW());
    for (let i = 0; i < SECOND_FACTOR_TRIES; i += 1) await statusOf(service.verify(USER, wrong));
    db.user.findUnique.mockClear();
    expect(await statusOf(service.verify(USER, codeAt()))).toBe(429);
    jest.setSystemTime(NOW + (SECOND_FACTOR_HOLD_SECONDS[0]! + 1) * 1000);
    await expect(service.verify(USER, codeAt())).resolves.toBe('totp');
  });

  it('makes each hold longer than the one before', async () => {
    const { service } = setup();
    let now = NOW;
    const wrong = () => wrongCodeFor(WINDOW());
    for (let i = 0; i < SECOND_FACTOR_TRIES - 1; i += 1)
      await statusOf(service.verify(USER, wrong()));
    for (const seconds of SECOND_FACTOR_HOLD_SECONDS) {
      expect(await statusOf(service.verify(USER, wrong()))).toBe(400);
      const held = (await service.verify(USER, wrong()).catch((e: unknown) => e)) as HttpException;
      expect(held.getStatus()).toBe(429);
      expect((held.getResponse() as { retry_after: number }).retry_after).toBe(seconds);
      now += (seconds + 1) * 1000;
      jest.setSystemTime(now);
    }
  });

  it('looks at no more than five codes of a burst that arrives together', async () => {
    const { service, db } = setup({ backupCodes: [bcrypt.hashSync('CCCC3333', 4)] });
    const outcomes = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        statusOf(service.verify(USER, `DDDD${String(i).padStart(4, '0')}`)),
      ),
    );
    expect(outcomes.filter((o) => o === 400)).toHaveLength(SECOND_FACTOR_TRIES);
    expect(outcomes.filter((o) => o === 429)).toHaveLength(40 - SECOND_FACTOR_TRIES);
    expect(db.row.backupCodes).toHaveLength(1);
  });

  it("counts across sign-ins: the count is the account's, and only a right code ends it", async () => {
    const { service, redis } = setup();
    const wrong = wrongCodeFor(WINDOW());
    for (let i = 0; i < SECOND_FACTOR_TRIES - 1; i += 1)
      await statusOf(service.verify(USER, wrong));
    await expect(service.verify(USER, codeAt())).resolves.toBe('totp');
    expect(redis.values.has(`second-factor:tries:${USER}`)).toBe(false);
    expect(redis.values.has(`second-factor:held:${USER}`)).toBe(false);
  });
});
