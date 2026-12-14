// The worker: sends events, handles the ones it listens to, keeps the CLI's library in sync
// with the shared activities/ folder, runs the renders one at a time, purges old videos.
import { configFromEnv } from './config.ts';
import { connect } from './db.ts';
import { consume, openBroker, sendOutbox, type ReceivedEvent } from './events.ts';
import { HttpFiles } from './files.ts';
import { GraphqlActivityDirectory, LibrarySync, rememberActivityFile } from './library.ts';
import { errorText, log } from './log.ts';
import { resendSearchDocuments } from './search.ts';
import { GraphqlShares } from './shares.ts';
import { purgeVideos, requeueInterrupted, runNextRender } from './videos.ts';
import { Wornways } from './wornways.ts';

const config = configFromEnv();
const db = connect(config.databaseUrl);
const files = new HttpFiles(config.filesUrl, config.serviceToken);
const shares = config.sharesGraphqlUrl
  ? new GraphqlShares(config.sharesGraphqlUrl, config.serviceToken)
  : null;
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
const HOUR = 3_600_000;
let stopping = false;

const syncLibrary = () =>
  library.sync().catch((error) => log.warning('Library sync failed', { error: errorText(error) }));

// --- Renders: one at a time, woken by a new request (LISTEN) or every 10 seconds ---
let wake: () => void = () => {};
async function renderLoop() {
  const interrupted = await requeueInterrupted(db);
  if (interrupted) log.info('Renders interrupted by a stop queued again', { count: interrupted });
  while (!stopping) {
    try {
      if (await runNextRender({ db, files, shares, library, cacheDir: config.cacheDir })) continue;
    } catch (error) {
      log.error('Render loop', { error: errorText(error) });
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}
const listener = await db.connect();
await listener.query('LISTEN wornways_render');
await listener.query('LISTEN wornways_sync');
listener.on('notification', (n) => (n.channel === 'wornways_render' ? wake() : void syncLibrary()));

// --- Events ---
const broker = await openBroker(config.brokerUrl);
const publishing = await broker.createConfirmChannel();
const receiving = await broker.createChannel();
async function outboxLoop() {
  while (!stopping) {
    try {
      if ((await sendOutbox(db, publishing)) > 0) continue;
    } catch (error) {
      log.error('Sending events', { error: errorText(error) });
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
await consume(db, receiving, async (event: ReceivedEvent) => {
  if (event.type === 'activities.activity.imported') {
    const { id, path } = event.data as { id?: string; path?: string | null };
    if (id && path) await rememberActivityFile(db, id, path);
    await library.sync();
  }
  if (event.type === 'search.reindex.requested') {
    const sent = await resendSearchDocuments(db, event.data);
    if (sent !== null)
      log.info('Search documents sent again for a reindex', { reindexId: event.data.reindexId, count: sent });
  }
});

// --- Every hour: sync; every day: purge ---
setInterval(() => void syncLibrary(), HOUR);
setInterval(
  () =>
    void purgeVideos(db).then(
      (n) => n && log.info('Videos purged', { count: n }),
      (e) => log.error('Purge', { error: errorText(e) }),
    ),
  24 * HOUR,
);

process.on('SIGTERM', () => {
  stopping = true;
  wake();
  void broker.close().finally(() => process.exit(0));
});
log.info('Worker started');
void syncLibrary();
void outboxLoop();
await renderLoop();
