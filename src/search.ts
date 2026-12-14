// The videos as the platform's search service finds them (personal-hub's contract/search.md): a
// video rendered or restored sends its search document (`wornways.searchDocument.updated`: its
// title, the look it was made with as the text, when it was rendered as the date, the admin app's
// videos screen as the link); a deleted one sends `wornways.searchDocument.deleted`. When search
// asks (`search.reindex.requested`), every video not deleted is sent again, at most 200 a second,
// then `wornways.searchReindex.completed`.
import type { Db, Queryable } from './db.ts';
import { recordEvent, type EventContext } from './events.ts';

export const TYPE = 'video';
const PAGE = 100;
const PER_SECOND = 200;

type VideoForSearch = { id: string; title: string; preset: string | null; created_at: Date };

/** A video's search document. */
export function searchDocument(video: VideoForSearch): Record<string, unknown> {
  return {
    type: TYPE,
    id: video.id,
    title: video.title,
    text: video.preset ? `Wornways video, ${video.preset}` : 'Wornways video',
    link: `/videos/${video.id}`,
    date: video.created_at.toISOString(),
  };
}

/** Records the video's search document, reading it in the change's transaction. */
export async function recordSearchDocument(
  tx: Queryable,
  id: string,
  context: EventContext = {},
): Promise<void> {
  const { rows } = await tx.query<VideoForSearch>(
    'SELECT id, title, preset, created_at FROM videos WHERE id = $1 AND deleted_at IS NULL',
    [id],
  );
  if (rows[0]) await recordEvent(tx, 'wornways.searchDocument.updated', id, searchDocument(rows[0]), context);
}

export async function recordSearchDeletion(
  tx: Queryable,
  id: string,
  context: EventContext = {},
): Promise<void> {
  await recordEvent(tx, 'wornways.searchDocument.deleted', id, { type: TYPE, id }, context);
}

/**
 * Answers `search.reindex.requested`: when wornways is asked (or every service is), every video not
 * deleted sends its document again, then the answer with how many. Returns null for a request that
 * is not ours.
 */
export async function resendSearchDocuments(
  db: Db,
  data: { reindexId?: unknown; services?: unknown },
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<number | null> {
  const services = Array.isArray(data.services) ? data.services : null;
  if (services !== null && !services.includes('wornways')) return null;
  const reindexId = typeof data.reindexId === 'string' ? data.reindexId : '';
  let count = 0;
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const started = Date.now();
    const { rows } = await db.query<VideoForSearch>(
      `SELECT id, title, preset, created_at FROM videos WHERE deleted_at IS NULL AND id > $1 ORDER BY id LIMIT ${PAGE}`,
      [after],
    );
    for (const video of rows)
      await recordEvent(db, 'wornways.searchDocument.updated', video.id, searchDocument(video));
    count += rows.length;
    const wait = (rows.length / PER_SECOND) * 1000 - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    if (rows.length < PAGE) break;
    after = rows[rows.length - 1]!.id;
  }
  await recordEvent(db, 'wornways.searchReindex.completed', reindexId, { reindexId, count });
  return count;
}
