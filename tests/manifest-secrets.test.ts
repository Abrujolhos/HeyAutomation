import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseManifest, ManifestError } from '../src/manifest/schema.js';

const UUID = '123e4567-e89b-12d3-a456-426614174000';
const base = () => ({ id: 'my-auto', name: 'My auto', description: 'Does a thing.', command: 'python', args: ['main.py'], timeout_sec: 60 });
function issuesOf(raw: unknown): string[] {
  try { parseManifest(raw, 'my-auto', '/tmp/autos'); } catch (e) {
    if (e instanceof ManifestError) return e.issues;
    throw e;
  }
  return [];
}
const has = (issues: string[], re: RegExp) => issues.some((i) => re.test(i));

describe('manifest secrets', () => {
  it('is optional and defaults to {}', () => {
    expect(parseManifest(base(), 'my-auto', '/tmp/autos').secrets).toEqual({});
  });
  it('accepts wincred and bws refs', () => {
    const m = parseManifest({ ...base(), secrets: { OPENAI_API_KEY: 'wincred:openai', Other_1: `bws:${UUID}` } }, 'my-auto', '/tmp/autos');
    expect(m.secrets).toEqual({ OPENAI_API_KEY: 'wincred:openai', Other_1: `bws:${UUID}` });
  });
  it('rejects invalid env names', () => {
    for (const bad of ['1A', 'A-B', 'A B', 'A=B', '']) {
      expect(has(issuesOf({ ...base(), secrets: { [bad]: 'wincred:x' } }), /secrets/), bad).toBe(true);
    }
  });
  it('rejects HEYAUTO_ prefix in any case', () => {
    for (const k of ['HEYAUTO_X', 'heyauto_x', 'HeyAuto_Run_Id']) {
      expect(has(issuesOf({ ...base(), secrets: { [k]: 'wincred:x' } }), /HEYAUTO_.*reserved/), k).toBe(true);
    }
  });
  it('rejects a collision with env keys (case-insensitive, like Windows)', () => {
    expect(has(issuesOf({ ...base(), env: { TOKEN: '1' }, secrets: { TOKEN: 'wincred:x' } }), /collides with env/)).toBe(true);
    expect(has(issuesOf({ ...base(), env: { token: '1' }, secrets: { TOKEN: 'wincred:x' } }), /collides with env/)).toBe(true);
    expect(issuesOf({ ...base(), env: { OTHER: '1' }, secrets: { TOKEN: 'wincred:x' } })).toEqual([]);
  });
  it('rejects two secrets whose names differ only in case', () => {
    expect(has(issuesOf({ ...base(), secrets: { Token: 'wincred:a', TOKEN: 'wincred:b' } }), /differ only in case/)).toBe(true);
  });
  it('rejects bad refs: provider, name, uuid, plain strings, non-strings', () => {
    for (const ref of ['x', 'vault:x', 'wincred:', 'wincred:../x', 'wincred:con', 'wincred:a/b', 'bws:nope', 'bws:', 'WINCRED:x', 'wincred:x extra']) {
      expect(has(issuesOf({ ...base(), secrets: { K: ref } }), /secrets\.K/), ref).toBe(true);
    }
    expect(has(issuesOf({ ...base(), secrets: { K: 5 } }), /secrets/)).toBe(true);
    expect(has(issuesOf({ ...base(), secrets: ['wincred:x'] }), /secrets/)).toBe(true);
  });
  it('the error never echoes a value that looks like a literal secret', () => {
    const literal = 'sk-live-ABCDEF1234567890';
    const issues = issuesOf({ ...base(), secrets: { K: literal } });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('\n')).not.toContain(literal);
    expect(issues.join('\n')).toMatch(/wincred:<name>/);
  });
  it('strict schema still rejects unknown keys', () => {
    expect(has(issuesOf({ ...base(), secret: { K: 'wincred:x' } }), /secret/)).toBe(true);
  });
  it('the template and RULES.md document the field', () => {
    const t = readFileSync(path.join(import.meta.dirname, '..', 'templates', 'automations', '_template', 'automation.yaml'), 'utf8');
    expect(t).toMatch(/secrets:/);
    const r = readFileSync(path.join(import.meta.dirname, '..', 'templates', 'automations', 'RULES.md'), 'utf8');
    expect(r).toMatch(/secrets:/);
    expect(r).toMatch(/wincred:/);
  });
});
