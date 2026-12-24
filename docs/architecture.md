# Architecture

One image, three containers: `wornways` (GraphQL, health, metrics), `wornways-worker` (events,
library, renders, purge) and the one-off `wornways-migrate`. PostgreSQL keeps the render jobs, the
videos, the library's index, the events to send. The cache volume keeps the Wornways CLI's
library, map tiles and the render in progress.

- **Library.** The worker lists `activities/` in the hub's files (this service may read it: label
  `personal-hub.files.read=activities`), downloads what is new and imports it into the CLI's
  library in the cache volume; `library_files` remembers which file became which library ids, so a
  removed or replaced file leaves the library. An emptied cache volume is noticed and everything is
  imported again. It syncs at start, every hour, on `activities.activity.imported`, before each
  render, and on `syncLibrary`.
- **The hub's activity ids.** A render can name activities by the hub's ids: `activity_files`
  maps them to their files, from `activities.activity.imported` events and, for activities older
  than this service, from the activities service's GraphQL (`activities { nodes { id name sport filePath } }`
  on the platform network). The same list gives the library the hub's names and sports of the activities.
- **Renders.** `renderVideo` checks the settings with the CLI's settings table and queues a job;
  the worker runs one at a time: `wornways render` with the flags, in a terminal (`script`), so
  the CLI prints its frames, which become the job's progress. The video goes to
  `wornways/videos/<id>.mp4` in files; a `Video` points to it (`file`, a federation reference to
  files' `File`). With `share: true`, the shares service makes a public link (30 days) with this
  service's token.
- **Videos** are soft-deleted with their file (files' trash), restored with it, purged after 30
  days.
- **Events out:** `wornways.render.requested`, `wornways.render.failed`, `wornways.video.rendered`,
  `.deleted`, `.restored`, `.purged`. **In:** `activities.activity.imported`.

## Key decisions

- Node and TypeScript, not PHP: the CLI is Node, so one runtime in the image; the platform's
  contract is language-agnostic (GraphQL, CloudEvents, HTTP).
- Node runs the TypeScript directly (type stripping): no build step; `tsc --noEmit` checks.
- The CLI at a pinned release, built in the image: Wornways stays unaware of the hub.
- The library and the settings table come from the built CLI's modules, the render from the CLI
  command: the command prints progress and keeps the render exactly as the CLI makes it.
- `script` gives the CLI a terminal: it prints its frame count only to one.
- Jobs in PostgreSQL (`FOR UPDATE SKIP LOCKED`, `LISTEN`/`NOTIFY`), not the broker: one worker,
  and the job's state is what the API shows anyway.
- One render at a time: the drawing already uses several cores.
- The hub's activity ids from events plus a read of the activities service's API for older ones:
  events alone would miss everything imported before this service ran.
