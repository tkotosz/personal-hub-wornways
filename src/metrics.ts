// GET /metrics: Prometheus text, metric names wornways_… (the platform's dashboards and
// alerts read them). Counted from the database when asked.
import type { Db } from './db.ts';

export async function metricsText(db: Db): Promise<string> {
  const jobs = await db.query<{ state: string; n: string }>(
    'SELECT state, count(*) AS n FROM render_jobs GROUP BY state',
  );
  const videos = await db.query<{ n: string; bytes: string | null }>(
    'SELECT count(*) AS n, sum(size_bytes) AS bytes FROM videos WHERE deleted_at IS NULL',
  );
  const renders = await db.query<{ n: string; seconds: string | null }>(
    `SELECT count(*) AS n, sum(extract(epoch FROM finished_at - started_at)) AS seconds
     FROM render_jobs WHERE state = 'done'`,
  );
  const library = await db.query<{ activity_count: number; age: string | null; failed: boolean }>(
    `SELECT activity_count, extract(epoch FROM now() - last_sync_at) AS age, last_sync_error IS NOT NULL AS failed
     FROM library_state WHERE id = 1`,
  );
  const outbox = await db.query<{ n: string; age: string | null }>(
    `SELECT count(*) AS n, extract(epoch FROM now() - min(created_at)) AS age FROM outbox WHERE sent_at IS NULL`,
  );
  const byState = new Map(jobs.rows.map((r) => [r.state, Number(r.n)]));
  const lib = library.rows[0];
  const lines = [
    '# HELP wornways_render_jobs Renders by state.',
    '# TYPE wornways_render_jobs gauge',
    ...['queued', 'running', 'done', 'failed', 'cancelled'].map(
      (state) => `wornways_render_jobs{state="${state}"} ${byState.get(state) ?? 0}`,
    ),
    '# HELP wornways_render_seconds Time from start to finish of the renders done.',
    '# TYPE wornways_render_seconds summary',
    `wornways_render_seconds_sum ${Number(renders.rows[0]?.seconds ?? 0)}`,
    `wornways_render_seconds_count ${Number(renders.rows[0]?.n ?? 0)}`,
    '# HELP wornways_videos Videos kept (not deleted).',
    '# TYPE wornways_videos gauge',
    `wornways_videos ${Number(videos.rows[0]?.n ?? 0)}`,
    "# HELP wornways_videos_bytes Their size in the hub's files.",
    '# TYPE wornways_videos_bytes gauge',
    `wornways_videos_bytes ${Number(videos.rows[0]?.bytes ?? 0)}`,
    "# HELP wornways_library_activities Activities in the CLI's library.",
    '# TYPE wornways_library_activities gauge',
    `wornways_library_activities ${lib?.activity_count ?? 0}`,
    '# HELP wornways_library_last_sync_age_seconds Seconds since the library was last synced (-1: never).',
    '# TYPE wornways_library_last_sync_age_seconds gauge',
    `wornways_library_last_sync_age_seconds ${lib?.age === null || lib?.age === undefined ? -1 : Math.round(Number(lib.age))}`,
    '# HELP wornways_library_last_sync_failed 1 when the last sync stopped with an error.',
    '# TYPE wornways_library_last_sync_failed gauge',
    `wornways_library_last_sync_failed ${lib?.failed ? 1 : 0}`,
    '# HELP wornways_outbox_pending Events not sent yet.',
    '# TYPE wornways_outbox_pending gauge',
    `wornways_outbox_pending ${Number(outbox.rows[0]?.n ?? 0)}`,
    '# HELP wornways_outbox_oldest_age_seconds Age of the oldest event not sent yet (0: none).',
    '# TYPE wornways_outbox_oldest_age_seconds gauge',
    `wornways_outbox_oldest_age_seconds ${Math.round(Number(outbox.rows[0]?.age ?? 0))}`,
  ];
  return lines.join('\n') + '\n';
}
