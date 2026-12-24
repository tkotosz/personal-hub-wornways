import { beforeAll, describe, expect, it } from 'vitest';
import { checkRender, settingDescriptions } from '../src/settings.ts';
import type { Wornways } from '../src/wornways.ts';
import { loadWornways } from './support.ts';

let wornways: Wornways;
beforeAll(async () => {
  wornways = await loadWornways();
});

describe("render settings, checked by the CLI's own table", () => {
  it('turns the request into CLI flags', () => {
    const result = checkRender(
      wornways,
      {
        preset: 'recap',
        from: '2026-10',
        to: '2026-11',
        sports: ['cycling', 'running'],
        durationSeconds: 40,
        size: 'square',
        settings: [
          { name: 'totals-card', value: 'false' },
          { name: 'camera-zoom', value: '120' },
        ],
      },
      [],
    );
    expect(result).toEqual({
      render: {
        flags: [
          '--preset',
          'recap',
          '--from',
          '2026-10',
          '--to',
          '2026-11',
          '--sport',
          'cycling,running',
          '--duration',
          '40',
          '--size',
          'square',
          '--no-totals-card',
          '--camera-zoom',
          '120',
        ],
        settings: expect.any(Array),
        title: 'Recap 2026-10 – 2026-11',
        preset: 'recap',
      },
    });
  });

  it('names the activities by their library ids, literally', () => {
    const result = checkRender(wornways, { preset: 'highlight', title: ' My ride ' }, ['a,b', 'c']);
    expect(result).toMatchObject({
      render: {
        flags: ['--preset', 'highlight', '--activity-id', 'a,b', '--activity-id', 'c'],
        title: 'My ride',
      },
    });
  });

  it('refuses what the CLI refuses, saying which field', () => {
    expect(checkRender(wornways, { durationSeconds: 500 }, [])).toEqual({
      errors: [
        { path: ['input', 'durationSeconds'], code: 'INVALID', message: expect.stringContaining('duration') },
      ],
    });
    expect(checkRender(wornways, { preset: 'nope' }, [])).toMatchObject({
      errors: [{ path: ['input', 'preset'] }],
    });
    expect(checkRender(wornways, { settings: [{ name: 'no-such-thing', value: '1' }] }, [])).toMatchObject({
      errors: [{ code: 'UNKNOWN_SETTING', path: ['input', 'settings', '0'] }],
    });
    expect(checkRender(wornways, { settings: [{ name: 'duration', value: '10' }] }, [])).toMatchObject({
      errors: [{ code: 'USE_FIELD' }],
    });
    expect(checkRender(wornways, { timeZone: 'Nowhere/Town' }, [])).toMatchObject({
      errors: [{ code: 'INVALID', path: ['input', 'timeZone'] }],
    });
    expect(checkRender(wornways, { settings: [{ name: 'totals-card', value: 'yes' }] }, [])).toMatchObject({
      errors: [{ code: 'INVALID' }],
    });
  });

  it('describes every setting the CLI takes', () => {
    const settings = settingDescriptions(wornways);
    expect(settings.map((s) => s.name)).toEqual(
      expect.arrayContaining(['preset', 'from', 'duration', 'camera', 'size']),
    );
    expect(settings.find((s) => s.name === 'camera')).toMatchObject({
      type: 'choice',
      choices: expect.arrayContaining(['follow']),
    });
  });
});
