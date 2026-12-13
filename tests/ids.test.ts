import { expect, it } from 'vitest';
import { isUuid, uuidv7 } from '../src/ids.ts';

it('makes time-ordered UUIDv7 ids', () => {
  const first = uuidv7(1_700_000_000_000);
  const later = uuidv7(1_700_000_000_001);
  expect(isUuid(first)).toBe(true);
  expect(first[14]).toBe('7');
  expect(['8', '9', 'a', 'b']).toContain(first[19]);
  expect(first < later).toBe(true);
});
