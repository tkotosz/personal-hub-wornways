import { rm } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { rememberActivityFile } from '../src/library.ts';
import { madeUpGpx } from './fixtures/gpx.ts';
import { useWorld } from './support.ts';

const ride = (day: number, km = 12) =>
  madeUpGpx({ start: new Date(Date.UTC(2026, 9, day, 7)), km, name: `Ride ${day}` });

describe('the library, kept the same as the shared activities folder', () => {
  const world = useWorld();

  it('imports each new file once, and remembers its library ids', async () => {
    await world.files.put('activities/2026/a.gpx', ride(1));
    await world.files.put('activities/2026/b.gpx', ride(3));
    await world.files.put('activities/imports/notes.txt', 'not an activity');

    expect(await world.library.sync()).toEqual({ added: 2, removed: 0, activityCount: 2 });
    expect(await world.library.sync()).toEqual({ added: 0, removed: 0, activityCount: 2 });

    const rows = (await world.db.query('SELECT path, track_ids FROM library_files ORDER BY path')).rows;
    expect(rows.map((r) => r.path)).toEqual(['activities/2026/a.gpx', 'activities/2026/b.gpx']);
    expect(rows.every((r) => r.track_ids.length === 1)).toBe(true);
    const state = (await world.db.query('SELECT * FROM library_state')).rows[0];
    expect(state).toMatchObject({ activity_count: 2, last_sync_error: null });
    expect(state.last_sync_at).toBeInstanceOf(Date);
  });

  it('reads a gzip-compressed file kept under a name without .gz', async () => {
    await world.files.put('activities/2025/ride.gpx', gzipSync(ride(2)));
    expect(await world.library.sync()).toEqual({ added: 1, removed: 0, activityCount: 1 });
  });

  it('tries an unreadable file again on the next sync', async () => {
    await world.files.put('activities/broken.fit', 'not a FIT file');
    expect(await world.library.sync()).toEqual({ added: 0, removed: 0, activityCount: 0 });
    expect((await world.db.query('SELECT count(*)::int AS n FROM library_files')).rows[0].n).toBe(0);
    expect(await world.library.sync()).toEqual({ added: 0, removed: 0, activityCount: 0 });
  });

  it('takes a removed file out, and a replaced one in again', async () => {
    await world.files.put('activities/a.gpx', ride(1));
    await world.files.put('activities/b.gpx', ride(3));
    await world.library.sync();

    await world.files.drop('activities/a.gpx');
    await world.files.put('activities/b.gpx', ride(5, 20));
    expect(await world.library.sync()).toEqual({ added: 1, removed: 1, activityCount: 1 });
  });

  it('imports everything again when the cache volume was emptied', async () => {
    await world.files.put('activities/a.gpx', ride(1));
    await world.library.sync();
    await rm(path.join(world.cacheDir, 'library'), { recursive: true, force: true });

    expect(await world.library.sync()).toEqual({ added: 1, removed: 0, activityCount: 1 });
  });

  it("finds the library ids of the hub's activities, by their files", async () => {
    await world.files.put('activities/a.gpx', ride(1));
    await world.files.put('activities/b.gpx', ride(3));
    // One known from an event, one listed by the activities service.
    await rememberActivityFile(world.db, 'act-1', 'activities/a.gpx');
    world.directory.activities.push(
      { id: 'act-2', name: 'Lake loop', sport: 'cycling', filePath: 'activities/b.gpx' },
      { id: 'manual', name: 'Gym', sport: 'strength_training', filePath: null },
    );
    await world.library.sync();

    const { trackIds, unknown } = await world.library.trackIdsOf(['act-1', 'act-2', 'act-9']);
    expect(trackIds).toHaveLength(2);
    expect(unknown).toEqual(['act-9']);
  });

  it("gives the activities the hub's names and sports, also after a rename", async () => {
    await world.files.put('activities/a.gpx', ride(1));
    const listed = { id: 'act-1', name: 'Lake loop', sport: 'gravel_cycling', filePath: 'activities/a.gpx' };
    world.directory.activities.push(listed);
    const kept = async () =>
      (await world.wornways.openLibrary(world.cacheDir)).all().map(({ name, sport }) => ({ name, sport }));

    await world.library.sync();
    expect(await kept()).toEqual([{ name: 'Lake loop', sport: 'gravel-ride' }]);

    listed.name = 'Around the lake';
    await world.library.sync();
    expect(await kept()).toEqual([{ name: 'Around the lake', sport: 'gravel-ride' }]);
  });

  it('syncs when the activities service cannot be asked', async () => {
    await world.files.put('activities/a.gpx', ride(1));
    world.directory.all = async function* () {
      throw new Error('activities is down');
    };
    expect(await world.library.sync()).toEqual({ added: 1, removed: 0, activityCount: 1 });
  });

  it('records why a sync failed', async () => {
    world.files.list = async function* () {
      throw new Error('files is down');
    };
    await expect(world.library.sync()).rejects.toThrow('files is down');
    expect((await world.db.query('SELECT last_sync_error FROM library_state')).rows[0].last_sync_error).toBe(
      'files is down',
    );
  });
});
