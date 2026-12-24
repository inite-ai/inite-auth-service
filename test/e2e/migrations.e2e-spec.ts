import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { closeDb, db } from './support/db';

afterAll(closeDb);

/**
 * Global setup emptied the database and ran scripts/migrate.js, so the schema
 * every other test in this suite runs on was built by the migrations alone.
 */
describe('migrations on an empty database', () => {
  it('applied every migration in the repository, none left failed or rolled back', async () => {
    const dir = resolve(__dirname, '../../prisma/migrations');
    const expected = readdirSync(dir)
      .filter((name) => statSync(join(dir, name)).isDirectory())
      .sort();
    const rows = await db().$queryRaw<
      Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>
    >`SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name`;

    expect(rows.map((r) => r.migration_name)).toEqual(expected);
    expect(rows.filter((r) => r.finished_at === null || r.rolled_back_at !== null)).toEqual([]);
  });
});
