# AGENTS.md

wornways is personal-hub's service for replay videos of the owner's activities, rendered with the
Wornways CLI (`tkotosz/personal-hub` is the platform; its `docs/architecture.md` is the source of
truth for the service contract, `contract/files.md` for the files). Node and TypeScript, run by
Node directly (type stripping, no build step); `docs/architecture.md` has the structure and the
key decisions.

## Commands

`make test`, `make lint` and `make check` need only Docker: they run in the image's `dev` stage
(the CLI at its pinned release) with a PostgreSQL of their own (`compose.test.yaml`, port 58532).

- `make test`: Vitest. One test renders a real (short, small) video: it needs the network for map
  tiles (cached in the `wornways-test-tiles` volume).
- `make lint`: `tsc --noEmit` (strict) and Prettier.

This repository builds a Docker image and knows nothing of where or how it runs. What the image accepts is
in the README ("The image"): keep it in step with the code. Which version runs, with which settings,
containers, labels and volumes, is decided in personal-hub (`services/wornways.yaml`), and so is running this
checkout on the local hub (there: `make dev service=wornways`).

**A release** is a GitHub release `vX.Y.Z` on `main` (`gh release create v1.2.3 --generate-notes`): it runs the
checks and publishes `tkotosz/personal-hub-wornways:X.Y.Z`, once; the tag is the only version. Its notes say
when a release needs a new setting, container or event label, which then changes in personal-hub with the version.

## Layout

- `src/server.ts`: HTTP: `/graphql/admin` (the subgraph, `src/graphql.ts`, `schema/admin.graphql`),
  `/health`, `/metrics` (`src/metrics.ts`), and its tools for Claude, `mcp-tools/admin.graphql`
  at `/mcp-tools/admin.graphql` (personal-hub's
  `contract/mcp-tools.md`). Its screens are in the admin app (`personal-hub-admin`).
- `src/worker.ts`: the worker: events out (outbox) and in, the library sync, the renders one at a
  time, the daily purge.
- `src/videos.ts`: render jobs and videos (request, run, cancel, delete, restore, purge).
- `src/settings.ts`: a render request as CLI flags, checked by the CLI's settings table.
- `src/library.ts`: the CLI's library in the cache volume, kept the same as `activities/` in files;
  which file each of the hub's activities has.
- `src/wornways.ts`: the CLI: its engine and library modules (from the built CLI in
  `/opt/wornways`), `wornways render` in a terminal for its progress.
- `src/files.ts`, `src/shares.ts`: the platform's files and shares services.
- `src/events.ts`, `src/db.ts`, `migrations/`: events (CloudEvents, outbox), PostgreSQL.
- `tests/`: Vitest; `tests/fakes.ts` (files in a folder, shares), `tests/fixtures/gpx.ts` (made-up
  rides).

## Rules that are easy to break

- No login code: the platform's gateways check the login.
- Nothing hub-specific goes into Wornways: the image builds a release as it is.
- Render settings come only through the CLI's settings table (`checkRender`), never as raw flags.
- The cache volume may be emptied at any time: the library is rebuilt from files.
- Every change others may care about is an event recorded in the change's transaction.
- Real activity data and rendered videos never go into git; test data is made up.
- Configuration comes from environment variables only; secrets never go into git.
