import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { undefinedFilterGuard } from './undefined-filter.guard';

// Build DATABASE_URL from individual DB_* env vars if not already set
if (!process.env.DATABASE_URL) {
  const user = process.env.DB_USER || 'postgres';
  const pass = process.env.DB_PASSWORD || '';
  const host = process.env.DB_HOST || 'localhost';
  const port = process.env.DB_PORT || '5432';
  const name = process.env.DB_NAME || 'inite_auth';
  process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${name}`;
}

/**
 * Every model query goes through the undefined-filter guard
 * (undefined-filter.guard.ts). `$extends` returns a new client and leaves
 * this one as it was, so the service hands out the extended client's models
 * and its `$transaction` (whose `tx` is then guarded too) and keeps
 * everything else (connection, raw queries, the Nest lifecycle) its own.
 */
function guarded<T extends PrismaClient>(base: T): T {
  const extended = base.$extends(undefinedFilterGuard) as unknown as Record<string | symbol, unknown>;
  const models = new Set<string | symbol>(
    Object.values(Prisma.ModelName).map((name) => name.charAt(0).toLowerCase() + name.slice(1)),
  );
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (models.has(prop)) return extended[prop];
      if (prop === '$transaction') {
        return (extended.$transaction as (...args: unknown[]) => unknown).bind(extended);
      }
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    // Prisma 7 ships the Rust-free client: the datasource URL no longer lives
    // in schema.prisma; the runtime connects through a driver adapter
    // (node-postgres pool) built from DATABASE_URL.
    super({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
    });
    return guarded(this);
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
