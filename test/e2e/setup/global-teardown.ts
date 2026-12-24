/**
 * Nothing to close by hand: src/main.ts keeps the application to itself, so
 * the Jest config ends the run with `forceExit`, which takes the in-process
 * app, its Redis clients and the mail sink with it. The database is left as
 * the run made it, for inspection; the next run empties it first.
 */
export default async function globalTeardown(): Promise<void> {
  await Promise.resolve();
}
