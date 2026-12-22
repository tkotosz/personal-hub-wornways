import type amqp from 'amqplib';
import { describe, expect, it } from 'vitest';
import { actorOf, recordEvent, sendOutbox } from '../src/events.ts';
import { useWorld } from './support.ts';

describe('who did it', () => {
  const world = useWorld();

  it('is the client a request names', () => {
    expect(actorOf('admin-app')).toBe('owner');
    expect(actorOf('claude')).toBe('claude');
    expect(actorOf('some-agent-2')).toBe('some-agent-2');
    expect(actorOf(null)).toBeNull();
    expect(actorOf('Some One')).toBeNull();
  });

  it('is on the event sent: the system without a request, nobody when the request names none', async () => {
    await recordEvent(world.db, 'wornways.video.rendered', 'v1', {});
    await recordEvent(world.db, 'wornways.video.deleted', 'v2', {}, { actor: 'owner' });
    await recordEvent(world.db, 'wornways.video.restored', 'v3', {}, { actor: null });
    const sent: { subject: string; actor?: string }[] = [];
    const channel = {
      publish: (_exchange: string, _key: string, content: Buffer) => {
        sent.push(JSON.parse(content.toString('utf8')));
        return true;
      },
      waitForConfirms: async () => {},
    } as unknown as amqp.ConfirmChannel;

    await sendOutbox(world.db, channel);

    expect(sent.map(({ subject, actor }) => [subject, actor])).toEqual([
      ['v1', 'system'],
      ['v2', 'owner'],
      ['v3', undefined],
    ]);
  });
});
