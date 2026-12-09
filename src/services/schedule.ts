import { Cron } from 'croner';
import type { Manifest } from '../manifest/schema.js';

type ScheduleTrigger = { type: 'schedule'; cron: string; tz?: string };

function crons(m: Manifest, tz: string): Cron[] {
  const out: Cron[] = [];
  for (const t of m.triggers) {
    if (t.type !== 'schedule') continue;
    try { out.push(new Cron((t as ScheduleTrigger).cron, { timezone: (t as ScheduleTrigger).tz ?? tz, paused: true })); } catch { /* manifesto já validado */ }
  }
  return out;
}

export function nextRunAt(m: Manifest, from: Date, tz: string): Date | null {
  let best: Date | null = null;
  for (const c of crons(m, tz)) {
    const n = c.nextRun(from);
    if (n && (!best || n < best)) best = n;
  }
  return best;
}

/**
 * Atrasada: depois da referência (último sucesso) já passaram dois slots esperados consecutivos sem sucesso,
 * ou seja nextRun(nextRun(ref)) < now. Sem horário não há atraso.
 */
export function isLateSince(m: Manifest, ref: Date, now: Date, tz: string): boolean {
  const first = nextRunAt(m, ref, tz);
  if (!first) return false;
  const second = nextRunAt(m, first, tz);
  return second !== null && second.getTime() < now.getTime();
}
