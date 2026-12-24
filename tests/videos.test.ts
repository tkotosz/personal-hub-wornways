import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { rememberActivityFile } from '../src/library.ts';
import {
  cancelRender,
  deleteVideo,
  purgeVideos,
  requestRender,
  requeueInterrupted,
  restoreVideo,
  runNextRender,
  type RenderDeps,
} from '../src/videos.ts';
import { resendSearchDocuments } from '../src/search.ts';
import { RenderError, type render } from '../src/wornways.ts';
import { madeUpGpx } from './fixtures/gpx.ts';
import { eventsOf, useWorld } from './support.ts';

/** Stands in for the CLI: writes a few bytes as the video and reports like the CLI. */
const fakeRender: typeof render = async ({ out, onProgress }) => {
  onProgress({ phase: 'rendering', progress: 0.5 });
  await writeFile(out, 'not really an mp4');
  return { width: 1080, height: 1920, durationSeconds: 15, frames: 450, activityCount: 1 };
};

describe('render jobs and videos', () => {
  const world = useWorld();
  const deps = (run: typeof render = fakeRender): RenderDeps => ({
    db: world.db,
    files: world.files,
    shares: world.shares,
    library: world.library,
    cacheDir: world.cacheDir,
    run,
  });

  it('queues a render, runs it, keeps the video in its own folder of files', async () => {
    const { job, userErrors } = await requestRender(world.db, world.wornways, world.library, {
      preset: 'highlight',
      from: '2026-10-01',
      to: '2026-10-01',
      share: true,
    });
    expect(userErrors).toEqual([]);
    expect(job).toMatchObject({ state: 'queued', title: 'Highlight 2026-10-01', share: true });

    expect(await runNextRender(deps())).toBe(true);
    expect(await runNextRender(deps())).toBe(false);

    const done = (await world.db.query('SELECT * FROM render_jobs WHERE id = $1', [job!.id])).rows[0];
    expect(done).toMatchObject({ state: 'done', progress: 1, error: null });
    const video = (await world.db.query('SELECT * FROM videos WHERE id = $1', [done.video_id])).rows[0];
    expect(video).toMatchObject({
      title: 'Highlight 2026-10-01',
      preset: 'highlight',
      width: 1080,
      height: 1920,
      duration_seconds: 15,
      file_path: `wornways/videos/${done.video_id}.mp4`,
      share_url: `https://share.example.test/${'x'.repeat(22)}`,
    });
    expect(video.settings).toEqual([
      { name: 'preset', value: 'highlight' },
      { name: 'from', value: '2026-10-01' },
      { name: 'to', value: '2026-10-01' },
    ]);
    expect(world.files.stored.get(video.file_path)).toMatchObject({
      id: video.file_id,
      mediaType: 'video/mp4',
    });
    expect(world.shares.made).toEqual([{ fileId: video.file_id, expiresInDays: 30 }]);
    expect((await eventsOf(world.db)).map((e) => e.type)).toEqual([
      'wornways.render.requested',
      'wornways.video.rendered',
      'wornways.searchDocument.updated',
    ]);
    const document = (await eventsOf(world.db)).at(-1)!;
    expect(document.data).toEqual({
      type: 'video',
      id: video.id,
      title: 'Highlight 2026-10-01',
      text: 'Wornways video, highlight',
      link: `/videos/${video.id}`,
      date: video.created_at.toISOString(),
    });
  });

  it('marks a render asked for by an automation automatic, and the video made from it; by hand by default', async () => {
    const { job: automatic } = await requestRender(world.db, world.wornways, world.library, {
      preset: 'highlight',
      automatic: true,
    });
    const { job: byHand } = await requestRender(world.db, world.wornways, world.library, {
      preset: 'highlight',
    });
    expect(automatic).toMatchObject({ automatic: true, flags: ['--preset', 'highlight'] });
    expect(byHand).toMatchObject({ automatic: false });

    await runNextRender(deps());
    await runNextRender(deps());
    const videos = (await world.db.query('SELECT job_id, automatic FROM videos ORDER BY id')).rows;
    expect(videos).toEqual([
      { job_id: automatic!.id, automatic: true },
      { job_id: byHand!.id, automatic: false },
    ]);
  });

  it('refuses settings the CLI refuses, and activities not in the library', async () => {
    expect(
      (await requestRender(world.db, world.wornways, world.library, { durationSeconds: 1 })).userErrors,
    ).toMatchObject([{ path: ['input', 'durationSeconds'], code: 'INVALID' }]);
    expect(
      (await requestRender(world.db, world.wornways, world.library, { activityIds: ['nowhere'] })).userErrors,
    ).toMatchObject([{ path: ['input', 'activityIds'], code: 'NOT_IN_LIBRARY' }]);
    expect((await world.db.query('SELECT count(*)::int AS n FROM render_jobs')).rows[0].n).toBe(0);
  });

  it("names the hub's activities by their library ids", async () => {
    await world.files.put(
      'activities/a.gpx',
      madeUpGpx({ start: new Date(Date.UTC(2026, 9, 1, 7)), km: 10 }),
    );
    await rememberActivityFile(world.db, 'act-1', 'activities/a.gpx');
    await world.library.sync();
    const trackId = (await world.db.query('SELECT track_ids FROM library_files')).rows[0].track_ids[0];

    const { job } = await requestRender(world.db, world.wornways, world.library, {
      preset: 'highlight',
      activityIds: ['act-1'],
    });
    expect(job!.flags).toEqual(['--preset', 'highlight', '--activity-id', trackId]);
  });

  it('records a failed render with the reason the CLI gave', async () => {
    await requestRender(world.db, world.wornways, world.library, { from: '2030' });
    await runNextRender(
      deps(async () => {
        throw new RenderError('nothing matches the filters');
      }),
    );
    const job = (await world.db.query('SELECT * FROM render_jobs')).rows[0];
    expect(job).toMatchObject({ state: 'failed', error: 'nothing matches the filters' });
    expect((await eventsOf(world.db)).at(-1)?.type).toBe('wornways.render.failed');
  });

  it('notifies the owner of a video or a failure when asked to, and renders in their time zone', async () => {
    const notifications = async () =>
      (await eventsOf(world.db)).filter((e) => e.type === 'wornways.notification.requested');
    const zones: (string | undefined)[] = [];
    const ask = { title: 'Lake loop', notify: true, timeZone: 'Asia/Tokyo' };

    await requestRender(world.db, world.wornways, world.library, { title: 'Quiet' });
    await runNextRender(deps());
    expect(await notifications()).toEqual([]);

    await requestRender(world.db, world.wornways, world.library, ask);
    await runNextRender(deps((options) => (zones.push(options.timeZone), fakeRender(options))));
    expect(zones).toEqual(['Asia/Tokyo']);
    const video = (await world.db.query(`SELECT id FROM videos WHERE title = 'Lake loop'`)).rows[0];
    expect((await notifications()).at(-1)).toMatchObject({
      subject: video.id,
      data: { title: 'Video ready', text: 'Lake loop', link: `/videos/${video.id}` },
    });

    await requestRender(world.db, world.wornways, world.library, ask);
    await runNextRender(
      deps(async () => {
        throw new RenderError('nothing matches the filters');
      }),
    );
    expect(await notifications()).toHaveLength(2);
    expect((await notifications()).at(-1)!.data).toMatchObject({
      title: 'Video not made',
      text: 'Lake loop: nothing matches the filters',
      link: '/videos',
    });
  });

  it('cancels a queued render only, and queues one left running by a stop again', async () => {
    const { job } = await requestRender(world.db, world.wornways, world.library, {});
    expect((await cancelRender(world.db, job!.id)).job).toMatchObject({ state: 'cancelled' });
    expect((await cancelRender(world.db, job!.id)).userErrors).toMatchObject([{ code: 'NOT_QUEUED' }]);

    const { job: second } = await requestRender(world.db, world.wornways, world.library, {});
    await world.db.query(`UPDATE render_jobs SET state = 'running' WHERE id = $1`, [second!.id]);
    expect(await requeueInterrupted(world.db)).toBe(1);
  });

  it('deletes a video with its file, restores both, purges after 30 days', async () => {
    await requestRender(world.db, world.wornways, world.library, {});
    await runNextRender(deps());
    const video = (await world.db.query('SELECT * FROM videos')).rows[0];

    const deleted = await deleteVideo(world.db, world.files, video.id);
    expect(deleted.video?.deleted_at).toBeInstanceOf(Date);
    expect(world.files.stored.get(video.file_path)?.deleted).toBe(true);

    const restored = await restoreVideo(world.db, world.files, video.id);
    expect(restored.video?.deleted_at).toBeNull();
    expect(world.files.stored.get(video.file_path)?.deleted).toBe(false);

    await deleteVideo(world.db, world.files, video.id);
    expect(await purgeVideos(world.db)).toBe(0);
    await world.db.query(`UPDATE videos SET deleted_at = now() - interval '31 days'`);
    expect(await purgeVideos(world.db)).toBe(1);
    expect((await eventsOf(world.db)).map((e) => e.type)).toEqual([
      'wornways.render.requested',
      'wornways.video.rendered',
      'wornways.searchDocument.updated',
      'wornways.video.deleted',
      'wornways.searchDocument.deleted',
      'wornways.video.restored',
      'wornways.searchDocument.updated',
      'wornways.video.deleted',
      'wornways.searchDocument.deleted',
      'wornways.video.purged',
    ]);
    expect((await deleteVideo(world.db, world.files, video.id)).userErrors).toMatchObject([
      { code: 'NOT_FOUND' },
    ]);
  });

  it("sends every video not deleted again when search asks, then answers; another service's request is not ours", async () => {
    await requestRender(world.db, world.wornways, world.library, {});
    await runNextRender(deps());
    await requestRender(world.db, world.wornways, world.library, {});
    await runNextRender(deps());
    const [first] = (await world.db.query('SELECT id FROM videos ORDER BY id')).rows;
    await deleteVideo(world.db, world.files, first.id);
    await world.db.query('DELETE FROM outbox');
    const noWait = async () => {};

    expect(
      await resendSearchDocuments(world.db, { reindexId: 'r1', services: ['activities'] }, noWait),
    ).toBeNull();
    expect(await resendSearchDocuments(world.db, { reindexId: 'r1', services: null }, noWait)).toBe(1);

    const events = await eventsOf(world.db);
    expect(events.map((e) => e.type)).toEqual([
      'wornways.searchDocument.updated',
      'wornways.searchReindex.completed',
    ]);
    expect(events[1]!.data).toEqual({ reindexId: 'r1', count: 1 });
  });
});
