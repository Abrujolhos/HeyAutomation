import { describe, it, expect } from 'vitest';
import { renderArgs } from '../src/engine/argtemplate.js';

const vars = { since: '2026-01-01T00:00:00.000Z', mode: 'draft', run_id: 'r1', config: { name: 'a "b" c $& d', n: 3, nested: { k: 'v' } } };

describe('renderArgs', () => {
  it('keeps a config value with spaces and quotes as one argument', () => {
    expect(renderArgs(['--name', '{{config.name}}', 'x={{config.n}}'], vars)).toEqual(['--name', 'a "b" c $& d', 'x=3']);
  });
  it('substitutes since, mode, run_id and nested config', () => {
    expect(renderArgs(['{{since}}|{{mode}}|{{run_id}}|{{config.nested.k}}'], vars)).toEqual(['2026-01-01T00:00:00.000Z|draft|r1|v']);
  });
  it('fails clearly on unknown placeholders and missing config keys', () => {
    expect(() => renderArgs(['{{nope}}'], vars)).toThrow(/unknown placeholder \{\{nope\}\}/);
    expect(() => renderArgs(['{{config.x}}'], vars)).toThrow(/config key 'x'/);
    expect(() => renderArgs(['{{config.constructor}}'], vars)).toThrow(/config key/);
  });
  describe('unsafe values', () => {
    const v = (config: Record<string, unknown>) => ({ ...vars, config });
    it('rejects control characters in config values', () => {
      expect(() => renderArgs(['{{config.q}}'], v({ q: '--live\nX' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['--q={{config.q}}'], v({ q: 'a\rb' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['--q={{config.q}}'], v({ q: 'a\0b' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['--q={{config.q}}'], v({ q: 'a\x1bb' }))).toThrow(/unsafe argument/);
    });
    it('rejects a leading dash when the placeholder is the whole element or starts it', () => {
      expect(() => renderArgs(['{{config.q}}'], v({ q: '--live' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{config.q}}=1'], v({ q: '-x' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{config.q}}'], v({ q: -5 }))).toThrow(/unsafe argument/);
    });
    it('rejects Unicode dashes, and a dash that ends up first after an empty placeholder', () => {
      expect(() => renderArgs(['{{config.q}}'], v({ q: '—Force' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{config.q}}'], v({ q: '–Force' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{config.q}}'], v({ q: '－x' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{since}}{{config.x}}'], { ...vars, since: '', config: { x: '-x' } })).toThrow(/unsafe argument/);
    });
    it('decides the leading slash on the rendered result (value-supplied rejected, template-literal allowed)', () => {
      expect(() => renderArgs(['{{config.q}}'], v({ q: '/Force' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{config.q}}/x'], v({ q: '/tmp' }))).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{since}}{{config.x}}'], { ...vars, since: '', config: { x: '/c' } })).toThrow(/unsafe argument/);
      expect(() => renderArgs(['{{config.a}}{{config.b}}'], v({ a: '', b: '/c' }))).toThrow(/unsafe argument/);
      expect(renderArgs(['/{{config.q}}'], v({ q: 'c' }))).toEqual(['/c']);
      expect(renderArgs(['/c={{config.q}}'], v({ q: '/x' }))).toEqual(['/c=/x']);
      expect(renderArgs(['--p={{config.q}}'], v({ q: '/tmp/x' }))).toEqual(['--p=/tmp/x']);
      expect(renderArgs(['--p=/x'], v({}))).toEqual(['--p=/x']);
    });
    it('still allows --k={{config.x}} with a dash value', () => {
      expect(renderArgs(['--k={{config.x}}'], v({ x: '—y' }))).toEqual(['--k=—y']);
    });
    it('allows a dash value after a prefix such as --q=', () => {
      expect(renderArgs(['--q={{config.q}}'], v({ q: '-5' }))).toEqual(['--q=-5']);
      expect(renderArgs(['{{config.q}}'], v({ q: 'plain -dash' }))).toEqual(['plain -dash']);
    });
  });
});
