// The HTTP side: GraphQL (/graphql/admin), /health, /metrics, and its MCP tool files
// (/mcp-tools/admin.graphql, collected by the platform: personal-hub's contract/mcp-tools.md).
// The worker (src/worker.ts) renders and syncs; both run from the same image.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createYoga } from 'graphql-yoga';
import { configFromEnv } from './config.ts';
import { connect } from './db.ts';
import { actorOf } from './events.ts';
import { HttpFiles } from './files.ts';
import { adminSchema, type RequestContext } from './graphql.ts';
import { GraphqlActivityDirectory, LibrarySync } from './library.ts';
import { errorText, log, traceIdOf, withLogContext } from './log.ts';
import { metricsText } from './metrics.ts';
import { Wornways } from './wornways.ts';

const config = configFromEnv();
const db = connect(config.databaseUrl);
const files = new HttpFiles(config.filesUrl, config.serviceToken);
const wornways = await Wornways.load(config.wornwaysDir);
const library = new LibrarySync(
  db,
  files,
  wornways,
  config.cacheDir,
  new GraphqlActivityDirectory(
    process.env.ACTIVITIES_GRAPHQL_URL ?? 'http://activities:8080/graphql/admin',
    config.serviceToken,
  ),
);

const yoga = createYoga<RequestContext>({
  schema: adminSchema({ db, files, library, wornways }),
  graphqlEndpoint: '/graphql/admin',
  landingPage: false,
  graphiql: false,
  logging: false,
  context: ({ request }) => ({
    events: {
      traceparent: request.headers.get('traceparent'),
      correlationId: request.headers.get('x-correlation-id'),
      actor: actorOf(request.headers.get('x-hub-client')),
    },
  }),
});

async function health(response: ServerResponse) {
  const checks: Record<string, string> = {};
  try {
    await db.query('SELECT 1');
    checks.database = 'ok';
  } catch (error) {
    checks.database = `down: ${errorText(error)}`;
  }
  checks.files = (await files.reachable()) ? 'ok' : 'down';
  const ok = checks.database === 'ok';
  response
    .writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
    .end(JSON.stringify({ status: ok ? 'ok' : 'down', checks }));
}

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  const url = request.url ?? '/';
  const ids = {
    correlationId: request.headers['x-correlation-id'] as string | undefined,
    traceId: traceIdOf(request.headers['traceparent'] as string | undefined),
  };
  withLogContext(ids, () => {
    if (url === '/health') return void health(response);
    if (url === '/metrics')
      return void metricsText(db).then(
        (text) => response.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(text),
        (error) => response.writeHead(500).end(errorText(error)),
      );
    if (url === '/mcp-tools/admin.graphql' && request.method === 'GET') {
      const tools = readFileSync(new URL('../mcp-tools/admin.graphql', import.meta.url));
      return void response
        .writeHead(200, { 'content-type': 'application/graphql; charset=utf-8' })
        .end(tools);
    }
    if (url.startsWith('/graphql/admin')) return void yoga(request, response);
    response.writeHead(404).end();
  });
});

server.listen(config.port, () => log.info('Listening', { port: config.port }));
const stop = () => server.close(() => void db.end().then(() => process.exit(0)));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
