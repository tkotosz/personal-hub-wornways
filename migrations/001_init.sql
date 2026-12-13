-- Videos, render jobs, the CLI library's index, events waiting to be sent.

CREATE TABLE render_jobs (
    id uuid PRIMARY KEY,
    -- queued, running, done, failed, cancelled
    state text NOT NULL,
    -- What was asked (the GraphQL input) and the CLI flags it became.
    input jsonb NOT NULL,
    flags jsonb NOT NULL,
    title text NOT NULL,
    share boolean NOT NULL DEFAULT false,
    -- While running: what it does (library, map, rendering, saving) and how far (0 to 1).
    phase text,
    progress double precision NOT NULL DEFAULT 0,
    error text,
    video_id uuid,
    created_at timestamptz NOT NULL,
    started_at timestamptz,
    finished_at timestamptz
);
CREATE INDEX render_jobs_waiting ON render_jobs (created_at) WHERE state = 'queued';

CREATE TABLE videos (
    id uuid PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES render_jobs (id),
    title text NOT NULL,
    preset text,
    -- The render settings as name and value pairs, as the CLI flags were given.
    settings jsonb NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    duration_seconds double precision NOT NULL,
    activity_count integer NOT NULL,
    size_bytes bigint NOT NULL,
    -- In the hub's files, the service's own folder: wornways/videos/<id>.mp4.
    file_path text NOT NULL,
    file_id text NOT NULL,
    share_url text,
    created_at timestamptz NOT NULL,
    deleted_at timestamptz
);
CREATE INDEX videos_listed ON videos (id DESC) WHERE deleted_at IS NULL;

-- The activity files imported into the CLI's library (in the cache volume), and the library's
-- activity ids each became. Emptied when the library is lost, then filled again from files.
CREATE TABLE library_files (
    path text PRIMARY KEY,
    sha256 text NOT NULL,
    track_ids jsonb NOT NULL,
    imported_at timestamptz NOT NULL
);

-- The activities service's activity ids and their files (activities.activity.imported), so a
-- render can name activities by the hub's ids.
CREATE TABLE activity_files (
    activity_id text PRIMARY KEY,
    path text NOT NULL
);
CREATE INDEX activity_files_path ON activity_files (path);

CREATE TABLE library_state (
    id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    last_sync_at timestamptz,
    last_sync_error text,
    activity_count integer NOT NULL DEFAULT 0
);
INSERT INTO library_state (id) VALUES (1);

-- Events, written in the same transaction as the change and sent by the worker.
CREATE TABLE outbox (
    id uuid PRIMARY KEY,
    type text NOT NULL,
    subject text NOT NULL,
    data jsonb NOT NULL,
    traceparent text,
    correlation_id text,
    created_at timestamptz NOT NULL,
    sent_at timestamptz
);
CREATE INDEX outbox_unsent ON outbox (created_at) WHERE sent_at IS NULL;

-- Events received and handled (delivery is at least once).
CREATE TABLE handled_events (
    id text PRIMARY KEY,
    handled_at timestamptz NOT NULL
);
