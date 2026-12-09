import { describe, expect, it } from 'vitest';
import { sessionTtlMs } from '../src/api/auth.js';

describe('sessionTtlMs', () => {
  it('defaults to 12 h', () => expect(sessionTtlMs({})).toBe(12 * 3_600_000));
  it('reads HEYAUTO_SESSION_HOURS', () => expect(sessionTtlMs({ HEYAUTO_SESSION_HOURS: '720' })).toBe(720 * 3_600_000));
  it.each(['0', '-5', 'abc', '99999', '1.5', ''])('ignores invalid value %j', (v) => {
    expect(sessionTtlMs({ HEYAUTO_SESSION_HOURS: v })).toBe(12 * 3_600_000);
  });
});
