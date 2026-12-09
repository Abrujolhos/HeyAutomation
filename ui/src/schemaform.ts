// Lógica pura do SchemaForm (sem React nem DOM): classifica o JSON Schema, converte texto em valores e valida.
// O servidor continua a ser a autoridade (ajv, 422); isto só dá feedback antes de gravar.

export type JsonSchema = Record<string, unknown>;
export type FieldKind = 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'stringArray' | 'json';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Tipo do controlo para um (sub)schema. Tudo o que não for simples e seguro cai em `json`. */
export function fieldKind(schema: unknown): FieldKind {
  if (!isObj(schema)) return 'json';
  if (Array.isArray(schema.enum)) {
    // enum só de valores simples da mesma natureza: o <select> devolve o valor original, não texto
    const ok = schema.enum.length > 0 && schema.enum.every((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean');
    return ok ? 'enum' : 'json';
  }
  if (schema.oneOf !== undefined || schema.anyOf !== undefined || schema.allOf !== undefined || schema.$ref !== undefined || schema.const !== undefined) return 'json';
  switch (schema.type) {
    case 'string': return 'string';
    case 'number': return 'number';
    case 'integer': return 'integer';
    case 'boolean': return 'boolean';
    case 'array': {
      const items = schema.items;
      return isObj(items) && items.type === 'string' && !Array.isArray(items.enum) && items.format === undefined ? 'stringArray' : 'json';
    }
    default: return 'json';
  }
}

export interface FieldDef {
  key: string;
  schema: JsonSchema;
  kind: FieldKind;
  label: string;
  description: string;
  required: boolean;
}

/** Campos de um schema de objeto. Devolve `null` se o schema da raiz não for um objeto com `properties` (usa-se então o editor JSON para tudo). */
export function fieldsOf(schema: unknown): FieldDef[] | null {
  if (!isObj(schema) || schema.type !== 'object' || !isObj(schema.properties)) return null;
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : []);
  return Object.entries(schema.properties).map(([key, s]) => {
    const sub = isObj(s) ? s : {};
    return {
      key, schema: sub, kind: fieldKind(sub),
      label: typeof sub.title === 'string' && sub.title ? sub.title : key,
      description: typeof sub.description === 'string' ? sub.description : '',
      required: required.has(key),
    };
  });
}

/** Número a partir do texto do campo. `undefined` = vazio; `Error` = inválido. */
export function parseNumberText(text: string, integer: boolean): number | undefined | Error {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t.replace(',', '.'));
  if (!Number.isFinite(n)) return new Error('Escreve um número.');
  if (integer && !Number.isInteger(n)) return new Error('Escreve um número inteiro.');
  return n;
}

/** Lista de textos a partir de uma linha por item (linhas vazias ignoradas). */
export function parseLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
}
export const linesToText = (v: unknown): string => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').join('\n') : '');

/** Editor JSON: devolve o valor ou o erro de sintaxe. Texto vazio = sem valor. */
export function parseJsonText(text: string): { ok: true; value: unknown } | { ok: true; value: undefined } | { ok: false; error: string } {
  if (text.trim() === '') return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (e) {
    return { ok: false, error: `JSON inválido: ${e instanceof Error ? e.message : 'erro de sintaxe'}` };
  }
}
export const jsonToText = (v: unknown): string => (v === undefined ? '' : JSON.stringify(v, null, 2));

/** Cópia dos valores com `key` posto (ou retirado, se `value` for `undefined`). Nunca muta. */
export function withValue(values: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const next = { ...values };
  if (value === undefined) delete next[key]; else next[key] = value;
  return next;
}

/** Validação mínima no cliente. Mensagens por campo; vazio = nada a assinalar. */
export function validateValues(schema: unknown, values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const fields = fieldsOf(schema);
  if (!fields) return out;
  for (const f of fields) {
    const v = values[f.key];
    if (v === undefined || v === null || (typeof v === 'string' && v === '' && f.kind !== 'string')) {
      if (f.required) out[f.key] = 'Campo obrigatório.';
      continue;
    }
    const s = f.schema;
    if (f.required && f.kind === 'string' && v === '' && (typeof s.minLength !== 'number' || s.minLength > 0)) { out[f.key] = 'Campo obrigatório.'; continue; }
    if (f.kind === 'string' && typeof v === 'string') {
      if (typeof s.minLength === 'number' && v.length < s.minLength) out[f.key] = `Mínimo de ${s.minLength} carateres.`;
      else if (typeof s.maxLength === 'number' && v.length > s.maxLength) out[f.key] = `Máximo de ${s.maxLength} carateres.`;
      // `pattern` vem do manifesto: não se executa no cliente (ReDoS); o servidor (ajv) decide e devolve 422
    } else if ((f.kind === 'number' || f.kind === 'integer') && typeof v === 'number') {
      if (f.kind === 'integer' && !Number.isInteger(v)) out[f.key] = 'Escreve um número inteiro.';
      else if (typeof s.minimum === 'number' && v < s.minimum) out[f.key] = `Mínimo: ${s.minimum}.`;
      else if (typeof s.maximum === 'number' && v > s.maximum) out[f.key] = `Máximo: ${s.maximum}.`;
    } else if (f.kind === 'stringArray' && Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems) out[f.key] = `Pelo menos ${s.minItems} item(ns).`;
      else if (typeof s.maxItems === 'number' && v.length > s.maxItems) out[f.key] = `No máximo ${s.maxItems} item(ns).`;
    }
  }
  return out;
}

/** Valores iguais (ordem das chaves ignorada), para saber se o formulário foi alterado. */
export function sameValues(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'undefined';
}
