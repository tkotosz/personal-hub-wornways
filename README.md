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

## CI and the image

GitHub Actions runs `make check`'s steps on every pull request and push to `main` (`ci.yml`; one
test renders a real short video, so it needs the network for map tiles), and publishes
`tkotosz/personal-hub-wornways:<commit>` (and `:latest`) to Docker Hub on every push to `main`
(`image.yml`; the repository secret `DOCKERHUB_TOKEN`, a Docker Hub token with Read & Write).
Dependabot's grouped updates merge on their own once CI passes. A deploy script that takes the
image of the deployed commit (as hello's `bin/deploy`) is still to come.

## The Wornways CLI in the image

The image builds the CLI from the public repository at the tag in the Dockerfile
(`WORNWAYS_TAG`, now `v0.14.2`): the engine and the CLI only. To move to a newer release, change
the tag, build, and run the tests (they use the CLI's settings table and library).

## License

MIT.
