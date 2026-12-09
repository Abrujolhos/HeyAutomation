import type { Db } from '../db/db.js';
import type { Manifest } from '../manifest/schema.js';
import { nextRunAt } from './schedule.js';

export interface Dashboard {
  runs24h: { total: number; succeeded: number; failed: number; cancelled: number };
  successRate24h: number | null;
  queued: number; running: number; late: string[];
  nextRuns: { id: string; at: string }[];
  killSwitch: { engaged: boolean; reason?: string; at?: string };
}

export interface DashboardDeps {
  db: Db; manifests: () => Manifest[]; now: () => Date; tz: string;
  isPaused: (id: string) => boolean; isLate: (m: Manifest, now: Date) => boolean;
  killSwitch: () => { engaged: boolean; reason?: string; at?: string };
}

export function createDashboard(d: DashboardDeps): () => Dashboard {
  return () => {
    const now = d.now();
    const r = d.db.prepare(
      `SELECT COUNT(*) AS total, SUM(status = 'succeeded') AS ok, SUM(status = 'failed') AS bad, SUM(status = 'cancelled') AS cx
       FROM runs WHERE queued_at >= ?`,
    ).get(new Date(now.getTime() - 86_400_000).toISOString()) as { total: number; ok: number | null; bad: number | null; cx: number | null };
    const count = (s: string) => (d.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE status = ?').get(s) as { n: number }).n;
    const ok = r.ok ?? 0;
    const bad = r.bad ?? 0;
    const ms = d.manifests();
    const nextRuns = ms.flatMap((m) => {
      if (d.isPaused(m.id)) return [];
      const n = nextRunAt(m, now, d.tz);
      return n ? [{ id: m.id, at: n.toISOString() }] : [];
    }).sort((a, b) => a.at.localeCompare(b.at)).slice(0, 10);
    return {
      runs24h: { total: r.total, succeeded: ok, failed: bad, cancelled: r.cx ?? 0 },
      successRate24h: ok + bad === 0 ? null : ok / (ok + bad),
      queued: count('queued'), running: count('running'),
      late: ms.filter((m) => d.isLate(m, now)).map((m) => m.id),
      nextRuns, killSwitch: d.killSwitch(),
    };
  };
}
