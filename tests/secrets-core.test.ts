import { describe, it, expect } from 'vitest';
import { assertSecretName, isValidEnvName, isValidSecretName, parseSecretRef } from '../src/secrets/refs.js';
import { createStreamMasker, maskPatterns, maskText, MIN_MASK_LEN } from '../src/secrets/mask.js';
import { createSecretResolver, SecretUnavailableError } from '../src/secrets/resolver.js';
import type { SecretProvider } from '../src/secrets/types.js';

describe('refs', () => {
  it('accepts plain names and rejects the rest', () => {
    for (const ok of ['a', 'api-key', 'My_Key.v2', 'x'.repeat(64)]) expect(isValidSecretName(ok), ok).toBe(true);
    for (const bad of ['', 'x'.repeat(65), 'a b', 'a/b', 'a\\b', '..', '.', 'a..b', '.hidden', 'trail.', 'a:b', 'ação', 'a\0b', 'a\nb']) {
      expect(isValidSecretName(bad), JSON.stringify(bad)).toBe(false);
    }
  });
  it('rejects Windows reserved device names (any case, with or without extension)', () => {
    for (const bad of ['con', 'CON', 'prn', 'Aux', 'nul', 'com1', 'COM9', 'lpt1', 'LPT9', 'con.txt', 'nul.v1']) {
      expect(isValidSecretName(bad), bad).toBe(false);
    }
    expect(isValidSecretName('console')).toBe(true);
    expect(isValidSecretName('com10')).toBe(true);
  });
  it('assertSecretName throws a clear error', () => {
    expect(() => assertSecretName('a/b')).toThrow(/secret name/i);
    expect(() => assertSecretName('ok')).not.toThrow();
  });
  it('parses provider refs; bws needs a UUID', () => {
    expect(parseSecretRef('wincred:my-key')).toEqual({ provider: 'wincred', id: 'my-key' });
    const u = '123e4567-e89b-12d3-a456-426614174000';
    expect(parseSecretRef(`bws:${u}`)).toEqual({ provider: 'bws', id: u });
    expect(parseSecretRef('bws:not-a-uuid')).toBeNull();
    expect(parseSecretRef('wincred:../x')).toBeNull();
    expect(parseSecretRef('wincred:')).toBeNull();
    expect(parseSecretRef('vault:x')).toBeNull();
    expect(parseSecretRef('plain')).toBeNull();
    expect(parseSecretRef('WINCRED:x')).toBeNull();
  });
  it('validates env names', () => {
    for (const ok of ['API_KEY', 'a', '_x', 'Mixed_Case1']) expect(isValidEnvName(ok), ok).toBe(true);
    for (const bad of ['', '1A', 'A-B', 'A B', 'A=B', 'A\0', 'x'.repeat(129)]) expect(isValidEnvName(bad), bad).toBe(false);
  });
});

describe('mask', () => {
  it('ignores values shorter than the minimum', () => {
    expect(MIN_MASK_LEN).toBe(6);
    expect(maskPatterns(['abcde', ''])).toEqual([]);
    expect(maskText(maskPatterns(['abcde']), 'abcde')).toBe('abcde');
  });
  it('replaces every literal occurrence, longest first', () => {
    const p = maskPatterns(['hunter2hunter2', 'hunter2']);
    expect(maskText(p, 'a hunter2hunter2 b hunter2')).toBe('a *** b ***');
  });
  it('handles regex metacharacters, quotes, unicode and multi-line values', () => {
    const v = 'p@ss$^.*+?()[]{}|\\"\'ç€\nsecond-line-here';
    const p = maskPatterns([v]);
    expect(maskText(p, `x ${v} y`)).toBe('x *** y');
    expect(maskText(p, 'x ' + v.replace('\n', '\r\n') + ' y')).toBe('x *** y');
    // each long line of a multi-line value is masked on its own too
    expect(maskText(p, 'oops second-line-here')).toBe('oops ***');
    // JSON-escaped and URL-encoded forms
    expect(maskText(p, `{"k":${JSON.stringify(v)}}`)).not.toContain('second-line-here');
    expect(maskText(maskPatterns(['a b&c=dddd']), 'q=a%20b%26c%3Ddddd')).toBe('q=***');
  });
  it('stream masker joins a value split between chunks (every split point)', () => {
    const v = 'sup3r-s3cret-value';
    const text = `before ${v} after\nnext ${v}\n`;
    const p = maskPatterns([v]);
    for (let cut = 1; cut < text.length; cut++) {
      const m = createStreamMasker(p);
      const out = m.write(text.slice(0, cut)) + m.write(text.slice(cut)) + m.end();
      expect(out, `cut ${cut}`).toBe('before *** after\nnext ***\n');
    }
  });
  it('stream masker with three-way and char-by-char splits', () => {
    const v = 'abcdef-ghijkl';
    const p = maskPatterns([v]);
    const m = createStreamMasker(p);
    let out = '';
    for (const ch of `xx${v}yy${v.slice(0, 5)}`) out += m.write(ch);
    out += m.end();
    expect(out).toBe(`xx***yy${v.slice(0, 5)}`);
  });
  it('stream masker does not delay text that cannot start a secret', () => {
    const m = createStreamMasker(maskPatterns(['zzzzzz-secret']));
    expect(m.write('hello world\n')).toBe('hello world\n');
    expect(m.write('partial zzz')).toBe('partial ');
    expect(m.end()).toBe('zzz');
  });
  it('no patterns: passes everything through', () => {
    const m = createStreamMasker([]);
    expect(m.write('abc')).toBe('abc');
    expect(m.end()).toBe('');
  });
});

function fakeProvider(name: string, data: Record<string, string>, log: string[] = []): SecretProvider {
  return {
    name,
    async get(ref) {
      log.push(`${name}:${ref}`);
      const v = data[ref];
      if (v === undefined) throw new Error('not found');
      return v;
    },
  };
}

describe('resolver', () => {
  const signal = new AbortController().signal;
  it('resolves env names from refs', async () => {
    const r = createSecretResolver({ providers: { wincred: fakeProvider('wincred', { a: 'AAAAAAA', b: 'BBBBBBB' }) } });
    const lease = await r.acquire({ X: 'wincred:a', Y: 'wincred:b' }, signal);
    expect(lease.values).toEqual({ X: 'AAAAAAA', Y: 'BBBBBBB' });
    lease.release();
  });
  it('fails closed with secret_unavailable:<ENV> and no ref or value in the message', async () => {
    const r = createSecretResolver({ providers: { wincred: fakeProvider('wincred', { a: 'AAAAAAA' }) } });
    const err = await r.acquire({ X: 'wincred:a', API_KEY: 'wincred:missing-ref-name' }, signal).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecretUnavailableError);
    expect((err as Error).message).toBe('secret_unavailable:API_KEY');
    expect((err as Error).message).not.toContain('missing-ref-name');
    expect((err as SecretUnavailableError).env).toBe('API_KEY');
  });
  it('fails closed for unknown provider, bad ref, empty value and provider exceptions', async () => {
    const r = createSecretResolver({ providers: { wincred: fakeProvider('wincred', { empty: '' }) } });
    for (const ref of ['bws:123e4567-e89b-12d3-a456-426614174000', 'nonsense', 'wincred:../x', 'wincred:empty']) {
      await expect(r.acquire({ K: ref }, signal)).rejects.toThrow('secret_unavailable:K');
    }
  });
  it('caches in memory with a 60 s TTL and clears when the last holder releases', async () => {
    let now = 1_000;
    const log: string[] = [];
    const r = createSecretResolver({ providers: { wincred: fakeProvider('wincred', { a: 'AAAAAAA' }, log) }, now: () => now });
    const l1 = await r.acquire({ X: 'wincred:a' }, signal);
    const l2 = await r.acquire({ Y: 'wincred:a' }, signal);
    expect(log).toHaveLength(1);
    expect(r.cacheSize()).toBe(1);
    now += 59_000;
    const l3 = await r.acquire({ X: 'wincred:a' }, signal);
    expect(log).toHaveLength(1);
    now += 2_000; // 61 s since the fetch
    const l4 = await r.acquire({ X: 'wincred:a' }, signal);
    expect(log).toHaveLength(2);
    for (const l of [l1, l2, l3]) l.release();
    expect(r.cacheSize()).toBe(1);
    l4.release();
    expect(r.cacheSize()).toBe(0);
    l4.release(); // idempotent
    expect(r.cacheSize()).toBe(0);
    await r.acquire({ X: 'wincred:a' }, signal).then((l) => l.release());
    expect(log).toHaveLength(3); // nothing survives the end of the run
  });
  it('a failed acquire leaves nothing cached', async () => {
    const r = createSecretResolver({ providers: { wincred: fakeProvider('wincred', { a: 'AAAAAAA' }) } });
    await expect(r.acquire({ X: 'wincred:a', Y: 'wincred:zz' }, signal)).rejects.toThrow();
    expect(r.cacheSize()).toBe(0);
  });
  it('an aborted signal fails closed', async () => {
    const ac = new AbortController();
    const slow: SecretProvider = { name: 'wincred', get: (_r, s) => new Promise((_res, rej) => s.addEventListener('abort', () => rej(new Error('aborted')))) };
    const r = createSecretResolver({ providers: { wincred: slow }, timeoutMs: 50 });
    await expect(r.acquire({ X: 'wincred:a' }, ac.signal)).rejects.toThrow('secret_unavailable:X');
  });
});

describe('resolver: partial failure and shared requests', () => {
  const never = new AbortController().signal;
  it('a late success after a failed acquire does not leave a secret in the cache', async () => {
    let release!: (v: string) => void;
    const late = new Promise<string>((r) => { release = r; });
    const p: SecretProvider = {
      name: 'wincred',
      async get(ref) { if (ref === 'bad') throw new Error('nope'); return late; },
    };
    const r = createSecretResolver({ providers: { wincred: p } });
    const pr = r.acquire({ A: 'wincred:bad', B: 'wincred:slow' }, never).then(() => null, (e: unknown) => e);
    expect(await pr).toBeInstanceOf(SecretUnavailableError);
    release('LATE-VALUE-1234');
    for (let i = 0; i < 10; i++) await new Promise((x) => setImmediate(x));
    expect(r.cacheSize()).toBe(0);
  });
  it('cancelling the first requester does not break another one waiting for the same ref', async () => {
    let resolveIt!: (v: string) => void;
    const gate = new Promise<string>((r) => { resolveIt = r; });
    let calls = 0;
    const p: SecretProvider = { name: 'wincred', async get() { calls++; return gate; } };
    const r = createSecretResolver({ providers: { wincred: p } });
    const a = new AbortController();
    const pa = r.acquire({ X: 'wincred:s' }, a.signal).then(() => null, (e: unknown) => e);
    const pb = r.acquire({ Y: 'wincred:s' }, never);
    await new Promise((x) => setImmediate(x));
    a.abort();
    expect(await pa).toBeInstanceOf(SecretUnavailableError);
    resolveIt('SHARED-VALUE-1234');
    const lease = await pb;
    expect(lease.values).toEqual({ Y: 'SHARED-VALUE-1234' });
    expect(calls).toBe(1);
    lease.release();
    expect(r.cacheSize()).toBe(0);
  });
  it('cancelling B does not wait for the shared request (no 20 s hang)', async () => {
    const p: SecretProvider = { name: 'wincred', get: () => new Promise<string>(() => { /* nunca resolve */ }) };
    const r = createSecretResolver({ providers: { wincred: p }, timeoutMs: 20_000 });
    const a = new AbortController();
    const b = new AbortController();
    void r.acquire({ X: 'wincred:s' }, a.signal).catch(() => undefined);
    const pb = r.acquire({ Y: 'wincred:s' }, b.signal).then(() => null, (e: unknown) => e);
    await new Promise((x) => setImmediate(x));
    const t0 = Date.now();
    b.abort();
    expect(await pb).toBeInstanceOf(SecretUnavailableError);
    expect(Date.now() - t0).toBeLessThan(1000);
    a.abort();
  });
});
