export type HeyEvent =
  | { type: 'progress'; pct?: number; message: string }
  | { type: 'output'; kind: 'file' | 'link' | 'report'; path?: string; url?: string; title: string }
  | { type: 'summary'; text: string };

const PREFIX = '::heyauto::';
const isStr = (v: unknown): v is string => typeof v === 'string';

/** Só linhas "::heyauto::{json}" válidas e de tipo conhecido; o resto devolve null. */
export function parseEventLine(line: string): HeyEvent | null {
  if (!line.startsWith(PREFIX)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(line.slice(PREFIX.length));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  switch (o.type) {
    case 'progress': {
      if (!isStr(o.message)) return null;
      if (o.pct !== undefined && typeof o.pct !== 'number') return null;
      return o.pct === undefined ? { type: 'progress', message: o.message } : { type: 'progress', pct: o.pct, message: o.message };
    }
    case 'output': {
      if (o.kind !== 'file' && o.kind !== 'link' && o.kind !== 'report') return null;
      if (!isStr(o.title)) return null;
      if (o.path !== undefined && !isStr(o.path)) return null;
      if (o.url !== undefined && !isStr(o.url)) return null;
      const e: HeyEvent = { type: 'output', kind: o.kind, title: o.title };
      if (o.path !== undefined) e.path = o.path;
      if (o.url !== undefined) e.url = o.url;
      return e;
    }
    case 'summary':
      return isStr(o.text) ? { type: 'summary', text: o.text } : null;
    default:
      return null;
  }
}
