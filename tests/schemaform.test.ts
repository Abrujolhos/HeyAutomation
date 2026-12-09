import { describe, it, expect } from 'vitest';
import {
  fieldKind, fieldsOf, jsonToText, linesToText, parseJsonText, parseLines, parseNumberText, sameValues, validateValues, withValue,
} from '../ui/src/schemaform.js';

describe('SchemaForm: field kinds', () => {
  it('maps the supported JSON Schema types', () => {
    expect(fieldKind({ type: 'string' })).toBe('string');
    expect(fieldKind({ type: 'number' })).toBe('number');
    expect(fieldKind({ type: 'integer' })).toBe('integer');
    expect(fieldKind({ type: 'boolean' })).toBe('boolean');
    expect(fieldKind({ type: 'string', enum: ['a', 'b'] })).toBe('enum');
    expect(fieldKind({ enum: [1, 2, 3] })).toBe('enum');
    expect(fieldKind({ type: 'array', items: { type: 'string' } })).toBe('stringArray');
  });
  it('falls back to the JSON editor for anything else', () => {
    expect(fieldKind({ type: 'object', properties: {} })).toBe('json');
    expect(fieldKind({ type: 'array', items: { type: 'number' } })).toBe('json');
    expect(fieldKind({ type: 'array', items: { type: 'string', enum: ['a'] } })).toBe('json');
    expect(fieldKind({ type: 'array' })).toBe('json');
    expect(fieldKind({ oneOf: [{ type: 'string' }, { type: 'number' }] })).toBe('json');
    expect(fieldKind({ anyOf: [] })).toBe('json');
    expect(fieldKind({ $ref: '#/x' })).toBe('json');
    expect(fieldKind({ type: ['string', 'null'] })).toBe('json');
    expect(fieldKind({ enum: [{ a: 1 }] })).toBe('json');
    expect(fieldKind({ enum: [] })).toBe('json');
    expect(fieldKind({})).toBe('json');
    expect(fieldKind(null)).toBe('json');
    expect(fieldKind('string')).toBe('json');
  });
});

describe('SchemaForm: fieldsOf', () => {
  it('lists properties with labels, descriptions and required flags', () => {
    const f = fieldsOf({
      type: 'object', required: ['name'],
      properties: { name: { type: 'string', title: 'Nome', description: 'Quem' }, n: { type: 'integer' }, weird: { type: 'object' } },
    });
    expect(f?.map((x) => [x.key, x.kind, x.label, x.required])).toEqual([
      ['name', 'string', 'Nome', true], ['n', 'integer', 'n', false], ['weird', 'json', 'weird', false],
    ]);
    expect(f?.[0]?.description).toBe('Quem');
  });
  it('returns null when the root is not an object with properties', () => {
    expect(fieldsOf({ type: 'array' })).toBeNull();
    expect(fieldsOf({ type: 'object' })).toBeNull();
    expect(fieldsOf(null)).toBeNull();
  });
});

describe('SchemaForm: parsing', () => {
  it('parses numbers, empty and invalid text', () => {
    expect(parseNumberText('42', true)).toBe(42);
    expect(parseNumberText(' 3,5 ', false)).toBe(3.5);
    expect(parseNumberText('', false)).toBeUndefined();
    expect(parseNumberText('abc', false)).toBeInstanceOf(Error);
    expect(parseNumberText('1.5', true)).toBeInstanceOf(Error);
    expect(parseNumberText('Infinity', false)).toBeInstanceOf(Error);
  });
  it('splits lines for string arrays', () => {
    expect(parseLines('a\n\n b \r\nc\n')).toEqual(['a', 'b', 'c']);
    expect(parseLines('')).toEqual([]);
    expect(linesToText(['a', 'b'])).toBe('a\nb');
    expect(linesToText(undefined)).toBe('');
  });
  it('validates JSON text and reports syntax errors', () => {
    expect(parseJsonText('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonText('  ')).toEqual({ ok: true, value: undefined });
    const bad = parseJsonText('{a:');
    expect(bad.ok).toBe(false);
    expect(jsonToText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(jsonToText(undefined)).toBe('');
  });
});

describe('SchemaForm: values', () => {
  it('withValue never mutates and removes undefined', () => {
    const a = { x: 1, y: 2 };
    const b = withValue(a, 'x', 5);
    expect(a).toEqual({ x: 1, y: 2 });
    expect(b).toEqual({ x: 5, y: 2 });
    expect(withValue(b, 'y', undefined)).toEqual({ x: 5 });
  });
  it('sameValues ignores key order', () => {
    expect(sameValues({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true);
    expect(sameValues({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameValues({ a: 1 }, {})).toBe(false);
  });
  it('validateValues flags required, bounds, patterns and item counts', () => {
    const schema = {
      type: 'object', required: ['greeting', 'count'],
      properties: {
        greeting: { type: 'string', minLength: 2, maxLength: 5, pattern: '^[a-z]+$' },
        count: { type: 'integer', minimum: 1, maximum: 10 },
        tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 },
      },
    };
    expect(validateValues(schema, {})).toEqual({ greeting: 'Campo obrigatório.', count: 'Campo obrigatório.' });
    expect(validateValues(schema, { greeting: 'a', count: 0 })).toEqual({ greeting: 'Mínimo de 2 carateres.', count: 'Mínimo: 1.' });
    expect(validateValues(schema, { greeting: 'abcdef', count: 11 })).toEqual({ greeting: 'Máximo de 5 carateres.', count: 'Máximo: 10.' });
    // o padrão do manifesto não é executado no cliente (ReDoS): quem decide é o servidor (ajv)
    expect(validateValues(schema, { greeting: 'AB', count: 1.5 }).greeting).toBeUndefined();
    const evil = { type: 'object', properties: { s: { type: 'string', pattern: '^(a+)+$' } } };
    const t0 = Date.now();
    expect(validateValues(evil, { s: 'a'.repeat(40) + '!' })).toEqual({});
    expect(Date.now() - t0).toBeLessThan(200);
    expect(validateValues(schema, { greeting: 'ok', count: 2, tags: [] }).tags).toBe('Pelo menos 1 item(ns).');
    expect(validateValues(schema, { greeting: 'ok', count: 2, tags: ['a', 'b', 'c'] }).tags).toBe('No máximo 2 item(ns).');
    expect(validateValues(schema, { greeting: 'ok', count: 2, tags: ['a'] })).toEqual({});
  });
  it('treats an empty required string as missing', () => {
    expect(validateValues({ type: 'object', required: ['s'], properties: { s: { type: 'string' } } }, { s: '' })).toEqual({ s: 'Campo obrigatório.' });
    expect(validateValues({ type: 'object', properties: { s: { type: 'string' } } }, { s: '' })).toEqual({});
  });
});
