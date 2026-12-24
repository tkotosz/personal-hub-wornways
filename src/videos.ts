// Render jobs and videos: what the GraphQL API asks for and what the worker does.
//
// A render is a job: queued, then running (one at a time: the CLI's drawing already uses
// several cores), then done with a video, or failed. The video goes to the service's own folder
// of the hub's files; a Video record points to it. Videos are soft-deleted (restorable for 30
// days, then purged), their files with them.
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { transaction, type Db, type Queryable } from './db.ts';
import { recordEvent, type EventContext } from './events.ts';
import { recordSearchDeletion, recordSearchDocument } from './search.ts';
import type { Files } from './files.ts';
import { uuidv7 } from './ids.ts';
import type { LibrarySync } from './library.ts';
import { errorText, log } from './log.ts';
import { checkRender, type RenderInput, type UserError } from './settings.ts';
import type { Shares } from './shares.ts';
import { render, type RenderProgress, type RenderReport, type Wornways } from './wornways.ts';

export const VIDEOS_FOLDER = 'wornways/videos';
export const RESTORABLE_DAYS = 30;
/** A public link made with the video (`share: true`) lasts this long. */
export const SHARE_DAYS = 30;

export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export type JobRow = {
  id: string;
  state: JobState;
  input: RenderInput;
  flags: string[];
  title: string;
  share: boolean;
  automatic: boolean;
  phase: string | null;
  progress: number;
  error: string | null;
  video_id: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

export type VideoRow = {
  id: string;
  job_id: string;
  title: string;
  preset: string | null;
  settings: { name: string; value: string }[];
  width: number;
  height: number;
  duration_seconds: number;
  activity_count: number;
  size_bytes: string;
  file_path: string;
  file_id: string;
  share_url: string | null;
  automatic: boolean;
  created_at: Date;
  deleted_at: Date | null;
};

/** Queues a render after checking its settings with the CLI's table. */
export async function requestRender(
  db: Db,
  wornways: Wornways,
  library: LibrarySync,
  input: RenderInput,
  context: EventContext = {},
): Promise<{ job: JobRow | null; userErrors: UserError[] }> {
  const { trackIds, unknown } = await library.trackIdsOf(input.activityIds ?? []);
  if (unknown.length)
    return {
      job: null,
      userErrors: [
        {
          path: ['input', 'activityIds'],
          code: 'NOT_IN_LIBRARY',
          message: `not in the library yet (no file, or not synced): ${unknown.join(', ')}`,
        },
      ],
    };
  const checked = checkRender(wornways, input, trackIds);
  if ('errors' in checked) return { job: null, userErrors: checked.errors };
  const id = uuidv7();
  const job = await transaction(db, async (tx) => {
    const { rows } = await tx.query<JobRow>(
      `INSERT INTO render_jobs (id, state, input, flags, title, share, automatic, created_at)
       VALUES ($1, 'queued', $2, $3, $4, $5, $6, now()) RETURNING *`,
      [
        id,
        JSON.stringify(input),
        JSON.stringify(checked.render.flags),
        checked.render.title,
        input.share === true,
        input.automatic === true,
      ],
    );
    await recordEvent(tx, 'wornways.render.requested', id, { id }, context);
    await tx.query(`SELECT pg_notify('wornways_render', $1)`, [id]);
    return rows[0]!;
  });
  return { job, userErrors: [] };
}

/** A queued render no longer wanted. A running one finishes (stopping it mid-frame saves little). */
export async function cancelRender(
  db: Db,
  id: string,
): Promise<{ job: JobRow | null; userErrors: UserError[] }> {
  const { rows } = await db.query<JobRow>(
    `UPDATE render_jobs SET state = 'cancelled', finished_at = now() WHERE id = $1 AND state = 'queued' RETURNING *`,
    [id],
  );
  if (rows[0]) return { job: rows[0], userErrors: [] };
  const existing = (await db.query<JobRow>('SELECT * FROM render_jobs WHERE id = $1', [id])).rows[0];
  return {
    job: existing ?? null,
    userErrors: [
      existing
        ? {
            path: ['id'],
            code: 'NOT_QUEUED',
            message: `the render is ${existing.state}; only a queued one can be cancelled`,
          }
        : { path: ['id'], code: 'NOT_FOUND', message: 'no such render' },
    ],
  };
}

export type RenderDeps = {
  db: Db;
  files: Files;
  shares: Shares | null;
  library: LibrarySync;
  cacheDir: string;
  /** Runs the CLI; replaced in tests. */
  run?: typeof render;
};

/** Takes the oldest queued render, if any, and runs it to the end. Returns whether there was one. */
export async function runNextRender(deps: RenderDeps): Promise<boolean> {
  const job = await transaction(deps.db, async (tx) => {
    const { rows } = await tx.query<JobRow>(
      `SELECT * FROM render_jobs WHERE state = 'queued' ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows[0]) return null;
    await tx.query(
      `UPDATE render_jobs SET state = 'running', started_at = now(), phase = 'library', progress = 0 WHERE id = $1`,
      [rows[0].id],
    );
    return rows[0];
  });
  if (!job) return false;

  const started = performance.now();
  const out = path.join(deps.cacheDir, 'renders', `${job.id}.mp4`);
  let lastWrite = 0;
  const progress = async ({ phase, progress }: RenderProgress) => {
    const now = performance.now();
    if (phase === 'rendering' && progress > 0 && progress < 1 && now - lastWrite < 1000) return;
    lastWrite = now;
    await deps.db.query('UPDATE render_jobs SET phase = $2, progress = $3 WHERE id = $1', [
      job.id,
      phase,
      progress,
    ]);
  };
  try {
    await deps.library.sync();
    await mkdir(path.dirname(out), { recursive: true });
    const report = await (deps.run ?? render)({
      flags: job.flags,
      out,
      cacheDir: deps.cacheDir,
      timeZone: job.input.timeZone ?? undefined,
      onProgress: (p) => void progress(p).catch(() => {}),
    });
    await progress({ phase: 'encoding', progress: 1 });
    await finishRender(deps, job, out, report);
    log.info('Video rendered', {
      jobId: job.id,
      seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
      videoSeconds: report.durationSeconds,
      frames: report.frames,
    });
  } catch (error) {
    log.warning('Render failed', { jobId: job.id, error: errorText(error) });
    await transaction(deps.db, async (tx) => {
      await tx.query(
        `UPDATE render_jobs SET state = 'failed', error = $2, finished_at = now() WHERE id = $1`,
        [job.id, errorText(error)],
      );
      await recordEvent(tx, 'wornways.render.failed', job.id, { id: job.id });
      if (job.input.notify)
        await recordNotification(tx, job.id, {
          dedupeKey: `render-failed:${job.id}`,
          title: 'Video not made',
          text: `${job.title}: ${errorText(error)}`,
          link: '/videos',
        });
    });
  } finally {
    await rm(out, { force: true });
  }
  return true;
}

async function finishRender(deps: RenderDeps, job: JobRow, out: string, report: RenderReport): Promise<void> {
  const videoId = uuidv7();
  const filePath = `${VIDEOS_FOLDER}/${videoId}.mp4`;
  const stored = await deps.files.upload(out, filePath, 'video/mp4');
  let shareUrl: string | null = null;
  if (job.share && deps.shares) {
    try {
      shareUrl = await deps.shares.create(stored.id, SHARE_DAYS);
    } catch (error) {
      log.warning('Video rendered, but no public link', { jobId: job.id, error: errorText(error) });
    }
  }
  const settings = settingsOf(job);
  await transaction(deps.db, async (tx) => {
    await tx.query(
      `INSERT INTO videos (id, job_id, title, preset, settings, width, height, duration_seconds, activity_count,
                           size_bytes, file_path, file_id, share_url, automatic, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())`,
      [
        videoId,
        job.id,
        job.title,
        job.input.preset ?? null,
        JSON.stringify(settings),
        report.width,
        report.height,
        report.durationSeconds,
        report.activityCount,
        (await stat(out)).size,
        filePath,
        stored.id,
        shareUrl,
        job.automatic,
      ],
    );
    await tx.query(
      `UPDATE render_jobs SET state = 'done', phase = NULL, progress = 1, video_id = $2, finished_at = now() WHERE id = $1`,
      [job.id, videoId],
    );
    await recordEvent(tx, 'wornways.video.rendered', videoId, { id: videoId, jobId: job.id });
    await recordSearchDocument(tx, videoId);
    if (job.input.notify)
      await recordNotification(tx, videoId, {
        dedupeKey: `video-rendered:${videoId}`,
        title: 'Video ready',
        text: job.title,
        link: `/videos/${videoId}`,
      });
  });
}

/** Asks for a notification to the owner (personal-hub's contract/notifications.md). */
async function recordNotification(
  tx: Queryable,
  subject: string,
  notification: { dedupeKey: string; title: string; text: string; link: string },
): Promise<void> {
  const text = notification.text.length > 300 ? `${notification.text.slice(0, 299)}…` : notification.text;
  await recordEvent(tx, 'wornways.notification.requested', subject, { ...notification, text });
}

/** The settings as name and value pairs, from the flags the CLI was given. */
function settingsOf(job: JobRow): { name: string; value: string }[] {
  const settings: { name: string; value: string }[] = [];
  for (let i = 0; i < job.flags.length; i++) {
    const flag = job.flags[i]!;
    const next = job.flags[i + 1];
    if (flag === '--activity-id') {
      i++;
      continue;
    }
    if (next !== undefined && !next.startsWith('--')) {
      settings.push({ name: flag.slice(2), value: next });
      i++;
    } else if (flag.startsWith('--no-')) settings.push({ name: flag.slice(5), value: 'false' });
    else settings.push({ name: flag.slice(2), value: 'true' });
  }
  return settings;
}

/** A render left running by a worker that stopped is queued again. */
export async function requeueInterrupted(db: Queryable): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE render_jobs SET state = 'queued', phase = NULL, progress = 0, started_at = NULL WHERE state = 'running'`,
  );
  return rowCount ?? 0;
}

export async function deleteVideo(
  db: Db,
  files: Files,
  id: string,
  context: EventContext = {},
): Promise<{ video: VideoRow | null; userErrors: UserError[] }> {
  const video = (await db.query<VideoRow>('SELECT * FROM videos WHERE id = $1', [id])).rows[0];
  if (!video)
    return { video: null, userErrors: [{ path: ['id'], code: 'NOT_FOUND', message: 'no such video' }] };
  if (video.deleted_at) return { video, userErrors: [] };
  await files.remove(video.file_path);
  const updated = await transaction(db, async (tx) => {
    const { rows } = await tx.query<VideoRow>(
      'UPDATE videos SET deleted_at = now() WHERE id = $1 RETURNING *',
      [id],
    );
    await recordEvent(tx, 'wornways.video.deleted', id, { id }, context);
    await recordSearchDeletion(tx, id, context);
    return rows[0]!;
  });
  return { video: updated, userErrors: [] };
}

export async function restoreVideo(
  db: Db,
  files: Files,
  id: string,
  context: EventContext = {},
): Promise<{ video: VideoRow | null; userErrors: UserError[] }> {
  const video = (await db.query<VideoRow>('SELECT * FROM videos WHERE id = $1', [id])).rows[0];
  if (!video)
    return { video: null, userErrors: [{ path: ['id'], code: 'NOT_FOUND', message: 'no such video' }] };
  if (!video.deleted_at) return { video, userErrors: [] };
  try {
    await files.restore(video.file_id);
  } catch (error) {
    return { video, userErrors: [{ path: ['id'], code: 'FILE_NOT_RESTORED', message: errorText(error) }] };
  }
  const updated = await transaction(db, async (tx) => {
    const { rows } = await tx.query<VideoRow>(
      'UPDATE videos SET deleted_at = NULL WHERE id = $1 RETURNING *',
      [id],
    );
    await recordEvent(tx, 'wornways.video.restored', id, { id }, context);
    await recordSearchDocument(tx, id, context);
    return rows[0]!;
  });
  return { video: updated, userErrors: [] };
}

/** Videos deleted more than 30 days ago are removed for good (files purges their files). */
export async function purgeVideos(db: Db): Promise<number> {
  return transaction(db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `DELETE FROM videos WHERE deleted_at < now() - make_interval(days => $1) RETURNING id`,
      [RESTORABLE_DAYS],
    );
    for (const { id } of rows) await recordEvent(tx, 'wornways.video.purged', id, { id });
    // Finished jobs without a video left (failed, cancelled, or the video purged).
    await tx.query(
      `DELETE FROM render_jobs j WHERE finished_at < now() - make_interval(days => $1)
       AND NOT EXISTS (SELECT 1 FROM videos v WHERE v.job_id = j.id)`,
      [RESTORABLE_DAYS],
    );
    return rows.length;
  });
}
