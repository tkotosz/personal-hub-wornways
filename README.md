# personal-hub-wornways

[personal-hub](https://github.com/tkotosz/personal-hub)'s Wornways service: the owner's activities
as replay videos, rendered on the server with the [Wornways](https://github.com/tkotosz/wornways)
CLI. The activities come from the hub's files (the shared `activities/` folder the activities
service fills); the videos go to the service's own folder there. The admin app and Claude (through
the platform's MCP gateway) start renders, follow them, and play, share, delete and restore the
videos.

## Running it

Next to a running personal-hub (`../personal-hub`, or `PLATFORM_DIR`), with the files service
(and, for activities by the hub's ids and public links, the activities and shares services):

```sh
make up        # .env, database, broker user and token (bin/add-service), build, start, compose
make stop      # stop it (its data stays)
```

`make test` (Vitest: unit, the database, the CLI's library, one real render; needs the network for
map tiles) and `make lint` (TypeScript, Prettier) run on their own, with a PostgreSQL of their own
(`compose.test.yaml`, port 58532).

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

The drawing uses several cores: the worker gets `WORNWAYS_RENDER_CPUS` (default 4).

## Search

Videos are findable through the platform's search service (personal-hub `contract/search.md`,
`src/search.ts`): a video rendered or restored sends its search document
(`wornways.searchDocument.updated`: its title, `/videos/<id>` as the link, when it was rendered as
the date), a deleted one sends `wornways.searchDocument.deleted`; the worker answers
`search.reindex.requested` by sending every video not deleted again, at most 200 a second, then
`wornways.searchReindex.completed`.

## CI and the image

GitHub Actions runs `make check`'s steps on every pull request and push to `main` (`ci.yml`; one
test renders a real short video, so it needs the network for map tiles), and publishes
`tkotosz/personal-hub-wornways:<commit>` (and `:latest`) to Docker Hub on every push to `main`
(`image.yml`; the repository secret `DOCKERHUB_TOKEN`, a Docker Hub token with Read & Write).
Dependabot's grouped updates merge on their own once CI passes.

## Deploying

`make deploy` deploys the latest commit on GitHub's `main` to the server, as hello does: it waits
for that commit's image on Docker Hub (and starts the image build when the commit has none, as
after a Dependabot auto-merge, which starts no workflow), creates the service's database, broker
user and service token on the first deploy (`bin/add-service`), copies `compose.yaml` to
`/opt/services/wornways/`, starts it on the platform's network and composes the gateways' schemas.
It reads the server's address and the deploy key from personal-hub's `.env.production`
(`PLATFORM_DIR`, default `../personal-hub`) and needs `gh` logged in. `DRY_RUN=1 bin/deploy`
prints what would run on the server instead.
Before anything changes on the server, personal-hub's `bin/schema-check` has the schema registry
check the commit's `schema/` and `mcp-tools/` files against the live APIs, and a refusal (a breaking
change, or one that breaks a tool or a public operation) stops the deploy; `ACCEPT_BREAKING=1 make
deploy` lets breaking changes through on purpose.

Settings, in `/opt/services/wornways/.env` on the server:

- `WORNWAYS_RENDER_CPUS=2` (written by the first deploy: the server measurement showed no gain
  from more cores), and `DATABASE_URL`, `MESSAGE_BROKER_URL`, `SERVICE_TOKEN` (written by the
  platform's `bin/add-service`).
- It uses the platform's files and shares and the activities app (addresses in
  `compose.yaml`): deploy activities first.

## The Wornways CLI in the image

The image builds the CLI from the public repository at the tag in the Dockerfile
(`WORNWAYS_TAG`, now `v0.14.3`): the engine and the CLI only. To move to a newer release, change
the tag, build, and run the tests (they use the CLI's settings table and library).

## License

MIT.
