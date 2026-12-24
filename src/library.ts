// The CLI's activity library in the cache volume, kept the same as the shared activities/
// folder of the hub's files. The database remembers which file became which library ids, so a
// new file is imported once and a removed one leaves the library. When the cache volume was
// emptied (the library is gone), the index is emptied too and everything is imported again.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import type { Files } from './files.ts';
import { errorText, log } from './log.ts';
import type { CliLibrary, ImportedTrack, Wornways } from './wornways.ts';

export const ACTIVITIES_FOLDER = 'activities';
/** Files the CLI reads; anything else in the folder (notes, exports being imported) is skipped. */
const ACTIVITY_FILE = /\.(fit|gpx|tcx)(\.gz)?$/i;

export type SyncResult = { added: number; removed: number; activityCount: number };

/** One of the hub's activities, as the activities service lists it. */
export type HubActivity = { id: string; name: string; sport: string; filePath: string | null };

/**
 * Which file each of the hub's activities has, and what it is called. Events tell this service about new activities;
 * the ones imported before it ran are read once a sync from the activities service's GraphQL on
 * the platform's network (its API, not its database).
 */
export interface ActivityDirectory {
  all(): AsyncIterable<HubActivity>;
}

export class GraphqlActivityDirectory implements ActivityDirectory {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(url: string, token: string, fetchFn: typeof fetch = fetch) {
    this.url = url;
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async *all(): AsyncIterable<HubActivity> {
    let after: string | null = null;
    do {
      const response = await this.fetchFn(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          query: `query ($after: String) { activities(first: 100, after: $after) {
            nodes { id name sport filePath } pageInfo { hasNextPage endCursor } } }`,
          variables: { after },
        }),
      });
      if (!response.ok) throw new Error(`activities: listing failed (${response.status})`);
      const body = (await response.json()) as {
        errors?: Array<{ message: string }>;
        data?: {
          activities: {
            nodes: HubActivity[];
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
          };
        };
      };
      if (!body.data)
        throw new Error(`activities: listing failed (${body.errors?.[0]?.message ?? 'no data'})`);
      yield* body.data.activities.nodes;
      after = body.data.activities.pageInfo.hasNextPage ? body.data.activities.pageInfo.endCursor : null;
    } while (after);
  }
}

export class LibrarySync {
  private running: Promise<SyncResult> | null = null;

  private readonly db: Db;

  private readonly files: Files;

  private readonly wornways: Wornways;

  private readonly cacheDir: string;

  private readonly directory: ActivityDirectory | null;

  constructor(
    db: Db,
    files: Files,
    wornways: Wornways,
    cacheDir: string,
    directory: ActivityDirectory | null = null,
  ) {
    this.db = db;

    this.files = files;

    this.wornways = wornways;

    this.cacheDir = cacheDir;

    this.directory = directory;
  }

  /** Syncs now, or waits for the sync already running. */
  sync(): Promise<SyncResult> {
    this.running ??= this.syncOnce().finally(() => (this.running = null));
    return this.running;
  }

  private async syncOnce(): Promise<SyncResult> {
    try {
      const result = await this.reconcile();
      await this.db.query(
        'UPDATE library_state SET last_sync_at = now(), last_sync_error = NULL, activity_count = $1',
        [result.activityCount],
      );
      if (result.added || result.removed) log.info('Library synced', result);
      return result;
    } catch (error) {
      await this.db.query('UPDATE library_state SET last_sync_at = now(), last_sync_error = $1', [
        errorText(error),
      ]);
      throw error;
    }
  }

  private async reconcile(): Promise<SyncResult> {
    const listed: HubActivity[] = [];
    if (this.directory) {
      // Only for the hub's ids and names of activities: the library syncs without it.
      try {
        for await (const activity of this.directory.all()) {
          if (!activity.filePath) continue;
          await rememberActivityFile(this.db, activity.id, activity.filePath);
          listed.push(activity);
        }
      } catch (error) {
        log.warning("The activities service's list was not read", { error: errorText(error) });
      }
    }
    const library = await this.wornways.openLibrary(this.cacheDir);
    if (!existsSync(path.join(this.cacheDir, 'library', 'activities.json'))) {
      // A new or emptied cache volume: what the index says was imported is gone.
      await this.db.query('DELETE FROM library_files');
    }
    const known = new Map(
      (
        await this.db.query<{ path: string; sha256: string; track_ids: string[] }>(
          'SELECT * FROM library_files',
        )
      ).rows.map((r) => [r.path, r]),
    );

    const present = new Map<string, string>();
    for await (const file of this.files.list(ACTIVITIES_FOLDER))
      if (ACTIVITY_FILE.test(file.path)) present.set(file.path, file.sha256);

    // Removed or replaced files leave the library first.
    let removed = 0;
    for (const [filePath, row] of known) {
      if (present.get(filePath) === row.sha256) continue;
      if (row.track_ids.length) await library.delete(row.track_ids);
      await this.db.query('DELETE FROM library_files WHERE path = $1', [filePath]);
      known.delete(filePath);
      if (!present.has(filePath)) removed++;
    }

    const missing = [...present].filter(([filePath]) => !known.has(filePath));
    let added = 0;
    if (missing.length) {
      await mkdir(path.join(this.cacheDir, 'downloads'), { recursive: true });
      const folder = await mkdtemp(path.join(this.cacheDir, 'downloads', 'sync-'));
      try {
        for (const [filePath, sha256] of missing) {
          const local = await this.download(filePath, folder);
          const result = await this.wornways.importInto(library, [local]);
          for (const { file, reason } of result.unreadable)
            log.warning('Activity file not read', { path: filePath, file, reason });
          await rm(local, { force: true });
          // Not read: not recorded, so the next sync tries it again (a later CLI may read it).
          if (result.unreadable.length > 0 && result.activities.length === 0) continue;
          await this.db.query(
            `INSERT INTO library_files (path, sha256, track_ids, imported_at) VALUES ($1, $2, $3, now())
             ON CONFLICT (path) DO UPDATE SET sha256 = $2, track_ids = $3, imported_at = now()`,
            [filePath, sha256, JSON.stringify(result.activities.map((a) => a.id))],
          );
          added++;
        }
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }
    await this.nameAsInHub(library, listed);
    return { added, removed, activityCount: library.size };
  }

  /**
   * The names and sports are the hub's: what a file says of itself is what the watch called it,
   * before the owner did. A file with several activities keeps its own names.
   */
  private async nameAsInHub(library: CliLibrary, listed: HubActivity[]): Promise<void> {
    const { rows } = await this.db.query<{ path: string; track_ids: string[] }>(
      'SELECT path, track_ids FROM library_files WHERE jsonb_array_length(track_ids) = 1',
    );
    const trackIds = new Map(rows.map((row) => [row.path, row.track_ids[0]!]));
    const { garminSport } = this.wornways.engine;
    const changed: ImportedTrack[] = [];
    for (const activity of listed) {
      const track = library.get(trackIds.get(activity.filePath!) ?? '');
      if (!track) continue;
      const name = activity.name.trim() || track.name;
      const sport = garminSport(activity.sport) ?? activity.sport.replaceAll('_', '-');
      if (name !== track.name || sport !== track.sport) changed.push({ ...track, name, sport });
    }
    await library.put(changed);
  }

  /**
   * Downloads a file for the CLI. A gzip-compressed file whose name does not say so (an
   * export's `.fit.gz` kept as `.fit`) gets `.gz` added: the CLI reads files by their names.
   */
  private async download(filePath: string, folder: string): Promise<string> {
    const local = path.join(folder, path.basename(filePath));
    await this.files.download(filePath, local);
    if (local.endsWith('.gz')) return local;
    const handle = await open(local);
    const head = new Uint8Array(2);
    await handle.read(head, 0, 2, 0);
    await handle.close();
    if (head[0] !== 0x1f || head[1] !== 0x8b) return local;
    await rename(local, `${local}.gz`);
    return `${local}.gz`;
  }

  /** The library ids of the hub's activities, from the files the activities service named. */
  async trackIdsOf(activityIds: readonly string[]): Promise<{ trackIds: string[]; unknown: string[] }> {
    if (activityIds.length === 0) return { trackIds: [], unknown: [] };
    const { rows } = await this.db.query<{ activity_id: string; track_ids: string[] | null }>(
      `SELECT a.activity_id, f.track_ids FROM activity_files a LEFT JOIN library_files f ON f.path = a.path
       WHERE a.activity_id = ANY($1)`,
      [activityIds],
    );
    const found = new Map(rows.map((r) => [r.activity_id, r.track_ids ?? []]));
    return {
      trackIds: activityIds.flatMap((id) => found.get(id) ?? []),
      unknown: activityIds.filter((id) => !found.get(id)?.length),
    };
  }
}

/** activities.activity.imported: remember the activity's file, then sync the library. */
export async function rememberActivityFile(db: Db, activityId: string, filePath: string): Promise<void> {
  await db.query(
    `INSERT INTO activity_files (activity_id, path) VALUES ($1, $2)
     ON CONFLICT (activity_id) DO UPDATE SET path = $2`,
    [activityId, filePath],
  );
}
