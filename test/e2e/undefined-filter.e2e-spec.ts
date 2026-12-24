import { PrismaService } from '../../src/prisma/prisma.service';
import { UndefinedFilterError } from '../../src/prisma/undefined-filter.guard';
import { E2E_DATABASE_URL } from './support/env';
import { signedInPerson } from './support/flows';
import { Visitor } from './support/http';

/**
 * The application's own Prisma client, on a real database: Prisma drops an
 * `undefined` value from a filter and the query then matches every row. The
 * client refuses such a query before it is sent.
 */
describe('the Prisma client refuses a query whose identifying filter is undefined', () => {
  let prisma: PrismaService;
  let userId: string;
  const absent = undefined as unknown as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = E2E_DATABASE_URL;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    userId = (await signedInPerson(new Visitor())).userId;
    await signedInPerson(new Visitor());
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it('finds, changes and removes nothing', async () => {
    await expect(prisma.user.findFirst({ where: { id: absent } })).rejects.toBeInstanceOf(
      UndefinedFilterError,
    );
    await expect(
      prisma.user.updateMany({ where: { id: absent }, data: { name: 'Everyone' } }),
    ).rejects.toBeInstanceOf(UndefinedFilterError);
    await expect(
      prisma.refreshToken.deleteMany({ where: { userId: absent, clientId: 'any' } }),
    ).rejects.toBeInstanceOf(UndefinedFilterError);
    expect(await prisma.user.count({ where: { name: 'Everyone' } })).toBe(0);
  });

  it('is refused inside a transaction too, in both forms', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.updateMany({ where: { email: absent }, data: { name: 'Everyone' } });
      }),
    ).rejects.toBeInstanceOf(UndefinedFilterError);
    await expect(
      prisma.$transaction([
        prisma.user.updateMany({ where: { id: absent }, data: { name: 'Everyone' } }),
      ]),
    ).rejects.toBeInstanceOf(UndefinedFilterError);
    expect(await prisma.user.count({ where: { name: 'Everyone' } })).toBe(0);
    expect(await prisma.user.count()).toBeGreaterThanOrEqual(2);
  });

  it('runs a complete query as before', async () => {
    const found = await prisma.user.findFirst({ where: { id: userId } });
    expect(found?.id).toBe(userId);
    const changed = await prisma.$transaction(async (tx) =>
      tx.user.updateMany({ where: { id: userId }, data: { name: 'One person' } }),
    );
    expect(changed.count).toBe(1);
    expect(await prisma.user.count({ where: { name: 'One person' } })).toBe(1);
    const rows = await prisma.$queryRaw<Array<{ one: number }>>`SELECT 1 AS one`;
    expect(rows[0]?.one).toBe(1);
  });
});
