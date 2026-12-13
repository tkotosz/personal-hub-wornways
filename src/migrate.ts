// The one-off wornways-migrate container: runs the migrations and declares the events exchange
// and this service's queue, then exits.
import { configFromEnv } from './config.ts';
import { connect, migrate } from './db.ts';
import { openBroker } from './events.ts';
import { log } from './log.ts';

const config = configFromEnv();
const db = connect(config.databaseUrl);
const ran = await migrate(db);
log.info('Migrations run', { ran });
await db.end();
const broker = await openBroker(config.brokerUrl);
await broker.close();
log.info('Exchange and queue declared');
