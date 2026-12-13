// One real render with the CLI in the image: a made-up ride, a short small video. Needs the
// network for map tiles (OpenFreeMap), cached in the test volume between runs.
import { stat } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { runNextRender, requestRender } from '../src/videos.ts';
import type { RenderProgress } from '../src/wornways.ts';
import { madeUpGpx } from './fixtures/gpx.ts';
import { useWorld } from './support.ts';

describe('a real render', () => {
  const world = useWorld();

  it('renders a highlight of a made-up ride and keeps it in files', async () => {
    process.env.XDG_CACHE_HOME = '/tiles';
    await world.files.put(
      'activities/ride.gpx',
      madeUpGpx({ start: new Date(Date.UTC(2026, 9, 1, 7)), km: 8 }),
    );
    const { job } = await requestRender(world.db, world.wornways, world.library, {
      preset: 'highlight',
      durationSeconds: 5,
      size: '360x640',
    });
    const seen: RenderProgress[] = [];
    const { render } = await import('../src/wornways.ts');
    await runNextRender({
      ...world,
      run: (options) => render({ ...options, onProgress: (p) => (seen.push(p), options.onProgress(p)) }),
    });

    const done = (await world.db.query('SELECT * FROM render_jobs WHERE id = $1', [job!.id])).rows[0];
    expect(done.error).toBeNull();
    expect(done.state).toBe('done');
    const video = (await world.db.query('SELECT * FROM videos')).rows[0];
    expect(video).toMatchObject({ width: 360, height: 640, activity_count: 1 });
    expect(video.duration_seconds).toBeGreaterThan(4);
    const stored = world.files.stored.get(video.file_path)!;
    expect(stored.size).toBeGreaterThan(10_000);
    expect((await stat(`${world.files.root}/${video.file_path}`)).size).toBe(stored.size);
    expect(seen.some((p) => p.phase === 'rendering' && p.progress > 0.5)).toBe(true);
  }, 180_000);
});
