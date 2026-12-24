import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { E2E_DATABASE_URL } from './env';

let client: PrismaClient | undefined;

/** The suite's own connection: fixtures the HTTP surface cannot make, and what a row says after a call. */
export function db(): PrismaClient {
  client ??= new PrismaClient({ adapter: new PrismaPg({ connectionString: E2E_DATABASE_URL }) });
  return client;
}

export async function closeDb(): Promise<void> {
  await client?.$disconnect();
  client = undefined;
}
