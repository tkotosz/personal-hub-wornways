import { createYoga } from 'graphql-yoga';
import { describe, expect, it } from 'vitest';
import { adminSchema, type RequestContext } from '../src/graphql.ts';
import { runNextRender } from '../src/videos.ts';
import { useWorld } from './support.ts';

describe('the admin subgraph', () => {
  const world = useWorld();

  async function ask(query: string, variables: Record<string, unknown> = {}) {
    const yoga = createYoga<RequestContext>({
      schema: adminSchema(world),
      graphqlEndpoint: '/graphql/admin',
      logging: false,
      context: () => ({
        events: {
          traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
          correlationId: 'c-1',
          actor: 'claude',
        },
      }),
    });
    const response = await yoga.fetch('http://wornways/graphql/admin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await response.json()) as { data?: Record<string, any>; errors?: unknown[] };
    if (body.errors) console.log(JSON.stringify(body.errors));
    return body;
  }

  it('offers its schema to the composition, with File as a reference', async () => {
    const { data } = await ask('{ _service { sdl } }');
    expect(data?._service.sdl).toContain('type Video @key(fields: "id")');
    expect(data?._service.sdl).toContain('type File @key(fields: "id", resolvable: false)');
  });

  it('renders, shows the progress, lists the video and resolves it for the gateways', async () => {
    const requested = await ask(
      `mutation ($input: RenderVideoInput!) { renderVideo(input: $input) {
        render { id state title queuePosition flags } userErrors { path code message } } }`,
      { input: { preset: 'highlight', from: '2026-10-01', to: '2026-10-01' } },
    );
    expect(requested.errors).toBeUndefined();
    const render = requested.data!.renderVideo.render;
    expect(render).toMatchObject({ state: 'QUEUED', title: 'Highlight 2026-10-01', queuePosition: 0 });
    expect((await world.db.query('SELECT traceparent, correlation_id, actor FROM outbox')).rows[0]).toEqual({
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      correlation_id: 'c-1',
      actor: 'claude',
    });

    await runNextRender({
      ...world,
      run: async ({ out }) => {
        await (await import('node:fs/promises')).writeFile(out, 'mp4');
        return { width: 1080, height: 1080, durationSeconds: 15, frames: 450, activityCount: 1 };
      },
    });

    const status = await ask(
      `query ($id: ID!) { render(id: $id) { state progress phase video { id title file { id } } } }`,
      {
        id: render.id,
      },
    );
    expect(status.data!.render).toMatchObject({
      state: 'DONE',
      progress: 1,
      phase: null,
      video: { title: 'Highlight 2026-10-01' },
    });
    const video = status.data!.render.video;

    const listed = await ask(
      '{ videos { nodes { id durationSeconds sizeBytes filePath createdAt render { id } } totalCount pageInfo { hasNextPage } } }',
    );
    expect(listed.data!.videos).toMatchObject({
      totalCount: 1,
      pageInfo: { hasNextPage: false },
      nodes: [{ id: video.id, durationSeconds: 15, sizeBytes: 3, render: { id: render.id } }],
    });

    const entity = await ask(
      `query ($r: [_Any!]!) { _entities(representations: $r) { ... on Video { id title } } }`,
      { r: [{ __typename: 'Video', id: video.id }] },
    );
    expect(entity.data!._entities).toEqual([{ id: video.id, title: 'Highlight 2026-10-01' }]);

    const deleted = await ask(
      `mutation ($id: ID!) { deleteVideo(id: $id) { video { deletedAt } userErrors { code } } }`,
      {
        id: video.id,
      },
    );
    expect(deleted.data!.deleteVideo.video.deletedAt).toMatch(/^\d{4}-/);
    expect((await ask('{ videos { totalCount } deletedVideos { totalCount } }')).data).toEqual({
      videos: { totalCount: 0 },
      deletedVideos: { totalCount: 1 },
    });
  });

  it('marks renders and their videos automatic when an automation asks; by hand by default', async () => {
    const renderVideo = `mutation ($input: RenderVideoInput!) { renderVideo(input: $input) {
      render { id automatic } userErrors { code } } }`;
    const automatic = (await ask(renderVideo, { input: { preset: 'highlight', automatic: true } })).data!
      .renderVideo.render;
    const byHand = (await ask(renderVideo, { input: { preset: 'highlight' } })).data!.renderVideo.render;
    expect(automatic.automatic).toBe(true);
    expect(byHand.automatic).toBe(false);

    const run = async ({ out }: { out: string }) => {
      await (await import('node:fs/promises')).writeFile(out, 'mp4');
      return { width: 1080, height: 1920, durationSeconds: 15, frames: 450, activityCount: 1 };
    };
    await runNextRender({ ...world, run });
    await runNextRender({ ...world, run });

    const status = await ask(`query ($id: ID!) { render(id: $id) { automatic video { automatic } } }`, {
      id: automatic.id,
    });
    expect(status.data!.render).toEqual({ automatic: true, video: { automatic: true } });
    const listed = await ask('{ videos { nodes { automatic render { id } } } }');
    expect(listed.data!.videos.nodes).toEqual([
      { automatic: false, render: { id: byHand.id } },
      { automatic: true, render: { id: automatic.id } },
    ]);
  });

  it('answers userErrors for settings the CLI refuses, and lists the settings', async () => {
    const refused = await ask(
      `mutation { renderVideo(input: { settings: [{ name: "camera", value: "sideways" }] }) {
        render { id } userErrors { path code message } } }`,
    );
    expect(refused.data!.renderVideo).toMatchObject({ render: null, userErrors: [{ code: 'USE_FIELD' }] });
    const settings = await ask(
      '{ renderSettings { name group type choices defaultValue } library { activityCount lastSyncAt } }',
    );
    expect(settings.data!.renderSettings.length).toBeGreaterThan(20);
    expect(settings.data!.library).toEqual({ activityCount: 0, lastSyncAt: null });
  });
});
