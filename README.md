# personal-hub-wornways

[personal-hub](https://github.com/tkotosz/personal-hub)'s Wornways service: the owner's activities
as replay videos, rendered on the server with the [Wornways](https://github.com/tkotosz/wornways)
CLI. The activities come from the hub's files (the shared `activities/` folder the activities
service fills); the videos go to the service's own folder there. The admin app and Claude (through
the platform's MCP gateway) start renders, follow them, and play, share, delete and restore the
videos.

## Working on it

`make test` (Vitest: unit, the database, the CLI's library, one real render; needs the network for
map tiles) and `make lint` (TypeScript, Prettier) need only Docker: they have a PostgreSQL of their own
(`compose.test.yaml`, port 58532). To run a checkout on a local personal-hub: `make dev service=wornways` there.

## Rendering

`renderVideo(input: { preset: "recap", from: "2026-11", to: "2026-11", sports: ["cycling"] })`
queues a render; `render(id)` shows its progress and, when done, the video. Every setting the CLI
takes can be given (`renderSettings` lists them, the input's `settings` sets them), and the CLI's
own settings table checks them, so the service never takes a setting the CLI would refuse.

Measured in the container with made-up activities, 1080×1920 at 30 fps (the development machine,
12 threads; the server measurement is still to do):

| Video                                       | All threads | 6 cores | 1 core |
| ------------------------------------------- | ----------- | ------- | ------ |
| highlight, 18.2 s (546 frames)              | 24 s        | –       | 125 s  |
| recap, 38.6 s (1,158 frames, 12 activities) | 51 s        | 51 s    | 145 s  |

The drawing uses several cores ("The image").

With `notify: true` the owner gets a notification when the video is ready, or why it could not be made
(`wornways.notification.requested`, personal-hub's `contract/notifications.md`). `timeZone` says whose days and
times count; without it they are UTC's.

The activities have the hub's names and sports in the videos, not the ones in their files: every sync of the library,
also the one before a render, takes them from the activities service. The admin app's video editor is Wornways' own
web app; `library { wornwaysVersion }` lets it check that both are the same release.

## Search

Videos are findable through the platform's search service (personal-hub `contract/search.md`,
`src/search.ts`): a video rendered or restored sends its search document
(`wornways.searchDocument.updated`: its title, `/videos/<id>` as the link, when it was rendered as
the date), a deleted one sends `wornways.searchDocument.deleted`; the worker answers
`search.reindex.requested` by sending every video not deleted again, at most 200 a second, then
`wornways.searchReindex.completed`.

## The image

`tkotosz/personal-hub-wornways:X.Y.Z`, published by the release `vX.Y.Z` (`release.yml`; the repository secret
`DOCKERHUB_TOKEN`, a Docker Hub token with Read & Write) once the checks passed. Dependabot's grouped
updates merge on their own once CI passes. HTTP on port 8080: `/graphql/admin`, `/mcp-tools/admin.graphql`,
`/health`, `/metrics`.

| Setting                  | What it is                                                                   |
| ------------------------ | ---------------------------------------------------------------------------- |
| `DATABASE_URL`           | PostgreSQL, `postgresql://user:password@host:5432/database`                  |
| `MESSAGE_BROKER_URL`     | RabbitMQ with the events exchange, `amqp://user:password@host:5672/%2f`      |
| `SERVICE_TOKEN`          | Its identity towards files, shares and activities                            |
| `FILES_URL`              | Files: activities in, videos out                                             |
| `SHARES_GRAPHQL_URL`     | Shares: a public link to a video                                             |
| `ACTIVITIES_GRAPHQL_URL` | Activities: the file, name and sport of each of the hub's activities         |
| `CACHE_DIR`              | The worker's folder for the CLI's library, map tiles and renders in progress |

| Command               | When                                                                        |
| --------------------- | --------------------------------------------------------------------------- |
| (the image's own)     | The HTTP server                                                             |
| `node src/migrate.ts` | Once before each new version starts: migrations, the exchange and the queue |
| `node src/worker.ts`  | Always running: the events, the library, the renders one at a time          |

It writes to `/tmp` and, the worker, to `CACHE_DIR`, which may be emptied at any time. A render uses the cores the
worker is given: up to 4 help on the development machine, more than 2 did not on the server.

## The Wornways CLI in the image

The image builds the CLI from the public repository at the tag in the Dockerfile
(`WORNWAYS_TAG`, now `v0.15.1`): the engine and the CLI only. To move to a newer release, change
the tag, build, and run the tests (they use the CLI's settings table and library).

## License

MIT.
