// Events: CloudEvents on the platform's `events` topic exchange (personal-hub's
// contract/events.md). Changes record their events in the change's transaction (the outbox);
// the worker sends them. Received events are handled once (by event id).
import amqp from 'amqplib';
import type { Db, Queryable } from './db.ts';
import { uuidv7 } from './ids.ts';
import { errorText, log, traceIdOf, withLogContext } from './log.ts';

export const EXCHANGE = 'events';
/** This service's queue (the broker user may use queues named wornways or wornways.*). */
export const QUEUE = 'wornways';
/** What this service listens to. */
export const BINDINGS = ['activities.activity.imported', 'search.reindex.requested'];

/**
 * The request a change comes from. `actor` is who did it (contract/events.md, "Who did it"): null
 * in a request that names nobody, left out where there is no request (the worker: the system).
 */
export type EventContext = {
  traceparent?: string | null;
  correlationId?: string | null;
  actor?: string | null;
};

/** Who acts in a request, from its `x-hub-client`: the admin app is the owner, any other client itself. */
export function actorOf(client: string | null): string | null {
  if (client === 'admin-app') return 'owner';
  return client !== null && /^[a-z][a-z0-9-]{0,63}$/.test(client) ? client : null;
}

/**
 * Records an event in the same transaction as the change it announces. Its time is the clock's,
 * not the transaction's start, so events of one transaction keep the order they were recorded in.
 */
export async function recordEvent(
  tx: Queryable,
  type: string,
  subject: string,
  data: Record<string, unknown>,
  context: EventContext = {},
): Promise<void> {
  await tx.query(
    `INSERT INTO outbox (id, type, subject, data, traceparent, correlation_id, actor, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())`,
    [
      uuidv7(),
      type,
      subject,
      JSON.stringify(data),
      context.traceparent ?? null,
      context.correlationId ?? null,
      context.actor === undefined ? 'system' : context.actor,
    ],
  );
}

export type ReceivedEvent = { id: string; type: string; subject?: string; data: Record<string, unknown> };

/** Connects to the broker and declares the exchange (topic, durable) and this service's queue. */
export async function openBroker(url: string): Promise<amqp.ChannelModel> {
  const connection = await amqp.connect(url);
  const channel = await connection.createChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  await channel.assertQueue(QUEUE, { durable: true });
  for (const pattern of BINDINGS) await channel.bindQueue(QUEUE, EXCHANGE, pattern);
  await channel.close();
  return connection;
}

/** Sends the outbox's unsent events, oldest first. Returns how many went out. */
export async function sendOutbox(db: Db, channel: amqp.ConfirmChannel, limit = 100): Promise<number> {
  const { rows } = await db.query<{
    id: string;
    type: string;
    subject: string;
    data: Record<string, unknown>;
    traceparent: string | null;
    correlation_id: string | null;
    actor: string | null;
    created_at: Date;
  }>('SELECT * FROM outbox WHERE sent_at IS NULL ORDER BY created_at, id LIMIT $1', [limit]);
  for (const row of rows) {
    const event = {
      specversion: '1.0',
      id: row.id,
      source: 'wornways',
      type: row.type,
      subject: row.subject,
      time: row.created_at.toISOString(),
      datacontenttype: 'application/json',
      data: row.data,
      ...(row.traceparent ? { traceparent: row.traceparent } : {}),
      ...(row.correlation_id ? { correlationid: row.correlation_id } : {}),
      ...(row.actor ? { actor: row.actor } : {}),
    };
    channel.publish(EXCHANGE, row.type, Buffer.from(JSON.stringify(event)), {
      contentType: 'application/cloudevents+json',
      persistent: true,
      messageId: row.id,
      headers: row.traceparent ? { traceparent: row.traceparent } : {},
    });
    await channel.waitForConfirms();
    await db.query('UPDATE outbox SET sent_at = now() WHERE id = $1', [row.id]);
  }
  return rows.length;
}

/**
 * Consumes this service's queue: each event is handled once (by id) and acknowledged after the
 * work is done; a failure puts it back for another try.
 */
export async function consume(
  db: Db,
  channel: amqp.Channel,
  handle: (event: ReceivedEvent) => Promise<void>,
): Promise<void> {
  await channel.prefetch(1);
  await channel.consume(QUEUE, async (message) => {
    if (!message) return;
    let event: ReceivedEvent;
    try {
      event = JSON.parse(message.content.toString('utf8'));
    } catch {
      log.warning('Unreadable event dropped');
      channel.ack(message);
      return;
    }
    const traceparent = (message.properties.headers?.['traceparent'] as string | undefined) ?? undefined;
    await withLogContext({ traceId: traceIdOf(traceparent) }, async () => {
      try {
        const seen = await db.query('SELECT 1 FROM handled_events WHERE id = $1', [event.id]);
        if (seen.rowCount === 0) {
          await handle(event);
          await db.query(
            'INSERT INTO handled_events (id, handled_at) VALUES ($1, now()) ON CONFLICT DO NOTHING',
            [event.id],
          );
        }
        channel.ack(message);
      } catch (error) {
        log.error('Event not handled; it comes back', {
          type: event.type,
          eventId: event.id,
          error: errorText(error),
        });
        setTimeout(() => channel.nack(message, false, true), 5000);
      }
    });
  });
}
