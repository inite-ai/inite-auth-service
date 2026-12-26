# Production deploy: a container swap with no gap

A merge to `main` deploys (`.github/workflows/deploy.yml`). The images are
built in CI; the runner on the host only pulls them and swaps containers.
Postgres and Redis are long-lived and are not touched.

Until December 2026 the deploy replaced the two app containers in place
(`docker-compose up -d`). Between the old container's stop and the new one's
first passing healthcheck Traefik had no backend: the API answered 404 and the
pages 502 for several seconds, on every deploy, for every product that signs
in here. Now each container is replaced by `deploy/gapless-swap.sh`.

## What a deploy does

1. Pulls this commit's two images (`ghcr.io/inite-ai/inite-auth-service` and
   `ghcr.io/inite-ai/inite-auth-frontend`, tagged by commit, read with the
   job's own token: the host keeps no registry login), then writes `.env`
   (`IMAGE_TAG` = the commit) and copies `deploy/docker-compose.prod.yml` to
   the host.
2. **Migration, once, before anything changes**: `node scripts/migrate.js` in
   a one-off container of the new API image. If it fails, no container is
   started or stopped and the job fails.
3. **New API container beside the old one** (`compose up --no-recreate
   --scale auth-service=2`). It has routers of its own, named
   `…-<SWAP_ID>`, with a higher priority than the old container's.
4. **Wait for its Docker healthcheck.** Traefik's docker provider leaves a
   container out while its health is `starting` or `unhealthy`, so until this
   moment every request still goes to the old container.
5. **Confirm the switch**: Traefik's access log must show a request served
   through a router of this `SWAP_ID`, and the probe URLs must answer.
6. If 4 or 5 does not happen in time, the new container is removed. The old
   one never stopped serving. The job fails.
7. **The name moves**: the old container becomes
   `inite-auth-service-retiring-<SWAP_ID>`, the new one `inite-auth-service`.
8. **The old container retires**: by now no router sends it anything. It gets
   SIGTERM and 30 s (`stop_grace_period`; `main.ts` enables Nest's shutdown
   hooks, so requests in flight finish), the probes run once more (a failure
   starts it again and removes the new one), then it is removed.
9. The same for `auth-frontend`.
10. As before: admin and OAuth client seeding, `/ready`, and this repo's old
    images are removed (the newest three stay).

Roll back by re-running the deploy workflow of the commit to go back to: it
swaps that commit's images in the same way. No migration is undone.
A commit from before the images moved to GHCR (December 2026) runs its own
workflow, which builds and pulls on Docker Hub: that works for as long as the
Docker Hub repositories and the `DOCKERHUB_*` secrets exist.

## Rules this puts on a change

**Two versions run at once for about a minute on every deploy, and the old
one runs on the new schema from step 2 on.**

- **A migration must be one the previous release can work with.** Add a
  nullable column or a column with a default, a new table, a new index: fine.
  Drop or rename a column or table, add `NOT NULL` without a default, narrow
  a type, change the meaning of stored values: split it. Release 1 adds the
  new shape and writes both; release 2 stops reading the old shape; release 3
  drops it. `docs/MIGRATIONS.md` has the same rule.
- **Nothing a request needs may live in one process.** Sessions, rate-limit
  counts, OAuth requests, device codes and challenges are in Redis or
  Postgres. A cache that each instance rebuilds is fine (settings, federation
  config and allowed origins are re-read within a minute).
- **A scheduled job must be safe to run twice at the same moment.** The
  existing ones delete expired rows (the same delete twice is harmless) or
  claim a row before acting on it (`SsfDeliveryService.drainFailedPush`).
- **Traefik labels** (`deploy/docker-compose.prod.yml`): a new router or
  service gets the `-${SWAP_ID:-0}` suffix; a router's priority is a band
  digit followed by `${SWAP_ID:-0}` (3 API paths, 2 the legacy redirect, 1
  pages). A middleware whose settings change gets a new name. For the length
  of a swap two containers carry these labels; a router that two containers
  define differently is dropped by Traefik.
- **The edge rules of the host** (`/opt/traefik/dynamic`, bans and blocks)
  have priorities of 9·10¹⁵. Router priorities here stay below 4·10¹⁰.

## Names

- `inite-auth-service`, `inite-auth-frontend`: always the live containers.
  `docker exec inite-auth-service …` (ADMIN-SETUP.md, docs/CLIENTS.md) and
  callers on the `traefik-global` network that use
  `http://inite-auth-service:3002` work as before. While the name moves
  (two renames, a few milliseconds) a new lookup of it can fail once.
- The compose alias `auth-service` resolves to every API container, also one
  that is still starting. Nothing in production should depend on it during a
  deploy. The frontend's `/admin/*` rewrite does (`frontend/next.config.js`).
- The API no longer publishes `127.0.0.1:3002` on the host: two containers
  cannot share a host port. Use `docker exec`.
- `inite-auth-postgres`, `inite-auth-redis`: unchanged.

## When a deploy stops half-way

Run on the host, in `/opt/projects/inite-auth-service`. The same holds for
`auth-frontend` / `inite-auth-frontend`. First look:

```bash
docker ps -a --filter label=com.docker.compose.service=auth-service \
  --format '{{.Names}}\t{{.Status}}\t{{.CreatedAt}}'
```

In every state below, **running the deploy workflow again is enough**: the
swap keeps the container named `inite-auth-service` as the live one, removes
any other container of the service, and swaps afresh. By hand:

- **Two running, the new one not yet named** (`inite-auth-service` is the old
  one, the other is `inite-auth-service-auth-service-N`). Traefik already
  sends requests to the newer one. To go back to the old one:
  `docker rm -f inite-auth-service-auth-service-N`. To finish forward:

  ```bash
  docker rename inite-auth-service inite-auth-service-retiring
  docker rename inite-auth-service-auth-service-N inite-auth-service
  docker stop -t 30 inite-auth-service-retiring && docker rm inite-auth-service-retiring
  ```

- **Renamed, the old one still running** (`inite-auth-service` is the new
  one, `inite-auth-service-retiring-<id>` is idle):
  `docker stop -t 30 inite-auth-service-retiring-<id> && docker rm inite-auth-service-retiring-<id>`.

- **Nothing running.** If a stopped container is listed, start the newest:
  `docker start inite-auth-service` (or the `-retiring-<id>` one). If none is
  left:

  ```bash
  SWAP_ID=$(date +%s) docker-compose up -d --no-deps auth-service
  docker rename "$(docker-compose ps -q auth-service)" inite-auth-service
  ```

  Traefik routes to it when its healthcheck passes (`docker ps` shows
  `healthy`).

## Rolling back the deploy procedure

Reverting the commit that introduced the swap needs no cleanup on the host.
The previous workflow copies the previous compose file (with
`container_name` and the `127.0.0.1:3002` port) and runs
`docker-compose up -d auth-service auth-frontend`; compose recreates the
service's container under the fixed name, and removes a second container of
the service if one is left. This was run in the reproduction from both
states (one container, and two) and came up each time. It replaces the
containers in place, so that one deploy has the gap of several seconds again.
Going forward again afterwards is the ordinary first run of the swap.

By hand, the same thing (the old compose file is in git history):

```bash
cd /opt/projects/inite-auth-service
git -C <a checkout of the repo> show <commit before the swap>:deploy/docker-compose.prod.yml > docker-compose.yml
docker-compose up -d auth-service auth-frontend
```

## The script on its own

`deploy/gapless-swap.sh --help` lists the options. It has no knowledge of this
product: it takes a compose service, the name the live container carries, an
optional one-off command, timeouts, and optionally Traefik's container and
probe URLs. A service can use it when it has:

- a Docker healthcheck (the script refuses a service without one);
- no `container_name:` and no fixed host `ports:`;
- router and service names ending in `-${SWAP_ID:-0}` and priorities that
  grow with `SWAP_ID`;
- a process that handles SIGTERM and is PID 1 (or behind an init);
- no state in the process or on the container's disk that a second copy
  would need or fight over. A worker, scheduler, queue consumer or
  long-polling bot is not swapped this way: it is stopped first and then
  started.

## Trying it

`test/deploy-swap/run.sh` starts a Traefik 3.0 with the host's provider
settings and this repo's production compose file, puts a constant load on
it, deploys several times and counts what failed:

```bash
test/deploy-swap/run.sh swap 3       # the procedure above, three deploys
test/deploy-swap/run.sh inplace 1    # the old way, for comparison
REAL=1 test/deploy-swap/run.sh swap 3   # the published images, with Postgres and Redis
```
