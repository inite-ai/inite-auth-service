# End-to-end tests

`npm test` runs the unit suite with Prisma and Redis stubbed. The end-to-end
suite in `test/e2e/` is the other half: the whole application, booted
in-process the way `node dist/main` boots it, against a real Postgres and a
real Redis, driven over HTTP. A change to a query or a migration is proven
here, not against a stub.

## Run it

Needs Docker (for the two services) and the usual `npm ci`.

```bash
npm run test:e2e:up     # Postgres on 127.0.0.1:5439, Redis on 127.0.0.1:6389
npm run test:e2e        # under half a minute
npm run test:e2e:down   # when you are done
```

One file, or one test:

```bash
npm run test:e2e -- test/e2e/device-flow.e2e-spec.ts
npm run test:e2e -- -t "revokes the whole family"
```

The services keep their data in memory and publish ports nothing else in this
repo uses, so they do not collide with `docker compose up` or the devcontainer.

To use services you already run, point the suite at them:

| Variable | Default | |
|---|---|---|
| `E2E_DATABASE_URL` | `postgresql://postgres:postgres@127.0.0.1:5439/auth_e2e` | The database name must end in `_e2e`: the setup **drops and rebuilds its schema** on every run and refuses any other name. |
| `E2E_REDIS_HOST`, `E2E_REDIS_PORT`, `E2E_REDIS_PASSWORD` | `127.0.0.1`, `6389`, none | Sessions and counters land here. Deleted at the start of a run: `signup:global`, the hour's count of sign-ups; `signup:no-email`, the hour's count of accounts created without an e-mail address; `mail:unproven:*`, the counts of mail to unproven addresses; `signup:verified:*`, the new verified accounts counted per mail domain; and `security-alerts:*`, what the alert evaluator remembers having alerted on. |
| `E2E_APP_LOGS` | unset | `1` prints the application's log to the terminal. |
| `E2E_APP_LOG_FILE` | `<tmp>/inite-auth-e2e-app.log` | Where the application's log goes otherwise. |

These are read by the test setup only. The application has no new variable.

## What a run does

`test/e2e/setup/global-setup.ts`, once per run:

1. Empties the database's `public` schema. Deletes the hour's count of sign-ups
   from Redis (`signup:global`), the one limit that is not per visitor, so a
   run does not inherit the sign-ups of the run before it.
2. Runs `scripts/migrate.js`, the repository's one migration path. On an empty
   database that is `prisma migrate deploy` over every migration, so a
   migration that does not apply from nothing fails the run
   (`migrations.e2e-spec.ts` then checks each one is recorded as applied).
3. Seeds the demo organisation with `scripts/seed-demo-org.ts`: the family's
   three personas and the ones the suite's clinic declares
   (`test/e2e/fixtures/clients/`).
4. Starts a mail sink on loopback: a minimal SMTP server the application
   delivers to, and an HTTP endpoint the tests read it through. The
   verification link a test follows is the one that was mailed.
5. Stores a small list of disposable-mail domains in `signup_domain_lists`,
   as a refresh a moment ago would have left it. The application loads it at
   start and, nothing being due, asks no source: a run reaches no network.
   Fetching itself is covered by unit tests against a loopback HTTP stub
   (`src/common/signup/__tests__/disposable-list.service.spec.ts`).
6. Starts a stand-in for the Turnstile verifier on loopback
   (`support/challenge-stub.ts`). The application runs with the challenge on
   for every door it can cover, so each sign-up and sign-in of the suite
   passes the real guard; a `Visitor` sends a solved token to those doors
   unless a test says otherwise.
7. Boots the application by importing `src/main.ts`, in production mode
   (RS256, production env checks), on a free port, and waits for `/health`.
   Signing keys and secrets are generated for the run and never written down.
   The boot happens from an empty working directory, so a developer's `.env`
   is not read and no `openapi.json` is written.

The tests then use `fetch` against that port. Each test's "browser" is a
`Visitor` (`support/http.ts`): its own cookie jar and its own client address,
sent as `X-Forwarded-For` from loopback, which the application trusts as it
trusts its reverse proxy. Rate limits stay on; each visitor simply has its own
allowance. `support/db.ts` is the suite's own Prisma connection, for fixtures
the HTTP surface cannot make (an operator-provisioned client, an organisation
membership) and for asserting what a row says after a call.

`src/main.ts` keeps the application object to itself, so the run ends with
Jest's `forceExit` rather than a clean shutdown.

## Writing a test

- Name the file `test/e2e/<area>.e2e-spec.ts`; `npm test` does not pick it up.
- Go through HTTP for the behaviour under test. Use `db()` for arrangement
  and for checking the stored result, not instead of the call.
- Make your own people and clients (`support/flows.ts`): tests share one
  database for the run and must not depend on each other's rows or order.
- Assert the security property, not only the happy path: what is refused, and
  that nothing was issued or stored when it was.
- If time has to pass, move the row's timestamps (see `letTheGracePass` in
  `authorization-code.e2e-spec.ts`) rather than sleeping or changing a setting.
- The suite is transpiled without type-checking for speed;
  `npx tsc -p test/e2e/tsconfig.json` checks it, and CI runs that first.

## In CI

The `e2e` job in `.github/workflows/ci.yml` runs the suite on every pull
request and on `main`, with Postgres and Redis as service containers. On a
failure it prints the tail of the application log.
