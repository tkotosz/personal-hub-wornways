// The admin subgraph (schema/admin.graphql): a Federation v2 subgraph the platform's gateways
// compose; the gateways check the login, this service has no login code.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { GraphQLScalarType, Kind, parse, type GraphQLSchema } from 'graphql';
import type { Db } from './db.ts';
import type { EventContext } from './events.ts';
import type { Files } from './files.ts';
import type { LibrarySync } from './library.ts';
import { settingDescriptions, type RenderInput } from './settings.ts';
import {
  cancelRender,
  deleteVideo,
  requestRender,
  restoreVideo,
  type JobRow,
  type VideoRow,
} from './videos.ts';
import type { Wornways } from './wornways.ts';

export type GraphqlDeps = { db: Db; files: Files; library: LibrarySync; wornways: Wornways };
export type RequestContext = { events: EventContext };

const SDL = readFileSync(path.join(import.meta.dirname, '..', 'schema', 'admin.graphql'), 'utf8');

const DateTime = new GraphQLScalarType({
  name: 'DateTime',
  serialize: (value) => (value instanceof Date ? value.toISOString() : String(value)),
  parseValue: (value) => new Date(String(value)),
  parseLiteral: (ast) => (ast.kind === Kind.STRING ? new Date(ast.value) : null),
});

const MAX_PAGE = 100;
const cursorOf = (id: string) => Buffer.from(id).toString('base64url');
const idOf = (cursor: string | null | undefined) =>
  cursor ? Buffer.from(cursor, 'base64url').toString() : null;

/** A page of rows ordered by id, newest first (ids are UUIDv7, so in creation order). */
async function page<T extends { id: string }>(
  db: Db,
  table: 'videos' | 'render_jobs',
  where: string,
  first: number,
  after: string | null | undefined,
) {
  const limit = Math.min(Math.max(first, 1), MAX_PAGE);
  const afterId = idOf(after);
  const { rows } = await db.query<T>(
    `SELECT * FROM ${table} WHERE ${where} ${afterId ? 'AND id < $2' : ''} ORDER BY id DESC LIMIT $1`,
    afterId ? [limit + 1, afterId] : [limit + 1],
  );
  const total = Number(
    (await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)).rows[0]!.n,
  );
  const nodes = rows.slice(0, limit);
  return {
    nodes,
    pageInfo: {
      hasNextPage: rows.length > limit,
      endCursor: nodes.length ? cursorOf(nodes.at(-1)!.id) : null,
    },
    totalCount: total,
  };
}

const jobById = async (db: Db, id: string) =>
  (await db.query<JobRow>('SELECT * FROM render_jobs WHERE id = $1', [id])).rows[0] ?? null;
const videoById = async (db: Db, id: string) =>
  (await db.query<VideoRow>('SELECT * FROM videos WHERE id = $1', [id])).rows[0] ?? null;

async function libraryState(db: Db, wornways: Wornways) {
  const row = (
    await db.query<{ last_sync_at: Date | null; last_sync_error: string | null; activity_count: number }>(
      'SELECT * FROM library_state WHERE id = 1',
    )
  ).rows[0]!;
  return {
    activityCount: row.activity_count,
    lastSyncAt: row.last_sync_at,
    lastSyncError: row.last_sync_error,
    wornwaysVersion: wornways.version,
  };
}

export function adminSchema(deps: GraphqlDeps): GraphQLSchema {
  const { db, files, library, wornways } = deps;
  return buildSubgraphSchema([
    {
      typeDefs: parse(SDL),
      resolvers: {
        DateTime,
        Query: {
          videos: (_: unknown, a: { first: number; after?: string }) =>
            page<VideoRow>(db, 'videos', 'deleted_at IS NULL', a.first, a.after),
          deletedVideos: (_: unknown, a: { first: number; after?: string }) =>
            page<VideoRow>(db, 'videos', 'deleted_at IS NOT NULL', a.first, a.after),
          video: (_: unknown, a: { id: string }) => videoById(db, a.id),
          renders: (_: unknown, a: { first: number; after?: string }) =>
            page<JobRow>(db, 'render_jobs', 'true', a.first, a.after),
          render: (_: unknown, a: { id: string }) => jobById(db, a.id),
          library: () => libraryState(db, wornways),
          renderSettings: () => settingDescriptions(wornways),
        },
        Mutation: {
          renderVideo: async (_: unknown, a: { input: RenderInput }, context: RequestContext) => {
            const { job, userErrors } = await requestRender(db, wornways, library, a.input, context.events);
            return { render: job, userErrors };
          },
          cancelRender: async (_: unknown, a: { id: string }) => {
            const { job, userErrors } = await cancelRender(db, a.id);
            return { render: job, userErrors };
          },
          deleteVideo: (_: unknown, a: { id: string }, context: RequestContext) =>
            deleteVideo(db, files, a.id, context.events),
          restoreVideo: (_: unknown, a: { id: string }, context: RequestContext) =>
            restoreVideo(db, files, a.id, context.events),
          syncLibrary: async () => {
            // The worker syncs (it holds the library); this asks it to start now.
            await db.query(`SELECT pg_notify('wornways_sync', '')`);
            return { library: await libraryState(db, wornways), userErrors: [] };
          },
        },
        Video: {
          __resolveReference: (reference: { id: string }) => videoById(db, reference.id),
          durationSeconds: (v: VideoRow) => v.duration_seconds,
          activityCount: (v: VideoRow) => v.activity_count,
          sizeBytes: (v: VideoRow) => Number(v.size_bytes),
          filePath: (v: VideoRow) => v.file_path,
          file: (v: VideoRow) => ({ __typename: 'File', id: v.file_id }),
          shareUrl: (v: VideoRow) => v.share_url,
          createdAt: (v: VideoRow) => v.created_at,
          deletedAt: (v: VideoRow) => v.deleted_at,
          render: (v: VideoRow) => jobById(db, v.job_id),
        },
        RenderJob: {
          state: (j: JobRow) => j.state.toUpperCase(),
          phase: (j: JobRow) => j.phase?.toUpperCase() ?? null,
          queuePosition: async (j: JobRow) =>
            j.state !== 'queued'
              ? null
              : Number(
                  (
                    await db.query<{ n: string }>(
                      `SELECT count(*) AS n FROM render_jobs WHERE state = 'queued' AND (created_at, id) < ($1, $2)`,
                      [j.created_at, j.id],
                    )
                  ).rows[0]!.n,
                ),
          video: (j: JobRow) => (j.video_id ? videoById(db, j.video_id) : null),
          createdAt: (j: JobRow) => j.created_at,
          startedAt: (j: JobRow) => j.started_at,
          finishedAt: (j: JobRow) => j.finished_at,
        },
      } as never,
    },
  ]);
}
