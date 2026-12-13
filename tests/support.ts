// Shared by the tests: the test database (compose.test.yaml), the CLI in the image, a
// temporary cache volume and files folder.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { connect, migrate, type Db } from '../src/db.ts';
import { LibrarySync } from '../src/library.ts';
import { Wornways } from '../src/wornways.ts';
import { ListedActivities, LocalFiles, RememberingShares } from './fakes.ts';

export const wornwaysDir = process.env.WORNWAYS_DIR ?? '/opt/wornways';

let wornwaysLoaded: Promise<Wornways> | null = null;
export const loadWornways = () => (wornwaysLoaded ??= Wornways.load(wornwaysDir));

export type World = {
  db: Db;
  files: LocalFiles;
  shares: RememberingShares;
  directory: ListedActivities;
  wornways: Wornways;
  library: LibrarySync;
  cacheDir: string;
};

/** A fresh world for each test: an empty database, cache volume and files. */
export function useWorld(): World {
  const world = {} as World;
  let scratch = '';
  beforeAll(async () => {
    world.db = connect(
      process.env.TEST_DATABASE_URL ?? 'postgresql://wornways:wornways@database:5432/wornways',
    );
    await migrate(world.db);
    world.wornways = await loadWornways();
  });
  beforeEach(async () => {
    await world.db.query(
      'TRUNCATE videos, render_jobs, library_files, activity_files, outbox, handled_events CASCADE',
    );
    await world.db.query(
      'UPDATE library_state SET last_sync_at = NULL, last_sync_error = NULL, activity_count = 0',
    );
    scratch = await mkdtemp(path.join(os.tmpdir(), 'wornways-test-'));
    world.cacheDir = path.join(scratch, 'cache');
    world.files = new LocalFiles(path.join(scratch, 'files'));
    world.shares = new RememberingShares();
    world.directory = new ListedActivities();
    world.library = new LibrarySync(world.db, world.files, world.wornways, world.cacheDir, world.directory);
  });
  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true });
  });
  afterAll(async () => {
    await world.db.end();
  });
  return world;
}

export async function eventsOf(
  db: Db,
): Promise<{ type: string; subject: string; data: Record<string, unknown> }[]> {
  return (await db.query('SELECT type, subject, data FROM outbox ORDER BY created_at, id')).rows;
}
