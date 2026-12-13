import { describe, expect, it } from 'vitest';
import { OutputReader, type RenderProgress } from '../src/wornways.ts';

describe("reading the CLI's output", () => {
  it('follows the frames and reads the video line, across chunks and terminal line ends', () => {
    const progress: RenderProgress[] = [];
    const reader = new OutputReader((p) => progress.push(p));
    reader.push('Library    12 activities\r\nSelected   1 activities with GPS (from …)\r\n');
    reader.push(
      'Tracks     1, 33 km, 2,377 points thinned to 1,900\r\nPace       one activity: 18.2 s video\r\n',
    );
    reader.push('\rRendering  frame 1/546\rRendering  frame 16/5');
    reader.push('46\rRendering  frame 541/546\r\x1b[K');
    reader.push('Video      /cache/renders/x.mp4  (1080x1920, 18.2 s, 30 fps, 546 frames)\r\n');
    reader.end();

    expect(reader.report).toEqual({
      activityCount: 1,
      width: 1080,
      height: 1920,
      durationSeconds: 18.2,
      frames: 546,
    });
    const rendering = progress.filter((p) => p.phase === 'rendering').map((p) => p.progress);
    expect(rendering).toEqual([0, 1 / 546, 16 / 546, 541 / 546]);
    expect(reader.lines.some((l) => l.startsWith('Rendering'))).toBe(false);
  });

  it('keeps the error line the CLI ends with', () => {
    const reader = new OutputReader(() => {});
    reader.push('wornways: nothing matches the filters\r\n');
    reader.end();
    expect(reader.lines).toEqual(['wornways: nothing matches the filters']);
  });
});
