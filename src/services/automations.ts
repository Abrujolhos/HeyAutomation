import type { AppConfig } from '../config.js';
import type { Db } from '../db/db.js';
import type { Manifest, Trigger } from '../manifest/schema.js';
import type { RunStatus } from '../engine/types.js';
import { effectiveMode } from '../engine/mode.js';
import { toSummary, type RunRow, type RunSummary } from './runs.js';
import type { LoadError } from '../manifest/loader.js';
import { isLateSince, nextRunAt } from './schedule.js';

export interface AutomationView {
  id: string; name: string; description: string; sendsExternal: boolean; mode: string;
  /** Modo com que as execuções correm de facto (plano A: envio externo é sempre rascunho) e o porquê. */
  effectiveMode: 'draft' | 'live'; modeReason: string | null;
  paused: boolean; pausedUntil: string | null; pauseReason: string | null;
  status: 'idle' | 'running' | 'queued' | 'paused' | 'late' | 'invalid';
  lastRun: RunSummary | null; nextRunAt: string | null; successRate7d: number | null;
  triggers: Trigger[]; hasConfig: boolean;
  /** Só para `invalid`: os problemas do automation.yaml. */
  error: string | null;
}

export interface AutomationsDeps {
  db: Db; config: AppConfig; manifests: () => Manifest[]; now: () => Date;
  isPaused: (id: string) => boolean;
  loadErrors?: () => LoadError[];
}

const DAY = 86_400_000;

export function createAutomationsService(d: AutomationsDeps) {
  /** Atrasada: tem horário, não está pausada e já passaram dois slots esperados seguidos sem sucesso. */
  function isLate(m: Manifest, now: Date): boolean {
    if (d.isPaused(m.id)) return false;
    const st = d.db.prepare('SELECT last_success_at FROM automation_state WHERE id = ?').get(m.id) as { last_success_at: string | null } | undefined;
    // sem nenhum sucesso, conta a partir da execução mais antiga conhecida; sem histórico não há atraso
    const first = d.db.prepare('SELECT MIN(queued_at) AS t FROM runs WHERE automation_id = ?').get(m.id) as { t: string | null };
    const ref = st?.last_success_at ?? first.t;
    if (!ref) return false;
    const refMs = Date.parse(ref);
    if (Number.isNaN(refMs)) return false;
    return isLateSince(m, new Date(refMs), now, d.config.tz);
  }

  function view(m: Manifest): AutomationView {
    const now = d.now();
    const state = d.db.prepare('SELECT paused, paused_until, pause_reason FROM automation_state WHERE id = ?').get(m.id) as
      { paused: number; paused_until: string | null; pause_reason: string | null } | undefined;
    const paused = d.isPaused(m.id);
    const last = d.db.prepare('SELECT * FROM runs WHERE automation_id = ? ORDER BY queued_at DESC, rowid DESC LIMIT 1').get(m.id) as unknown as RunRow | undefined;
    const active = (s: RunStatus) => (d.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE automation_id = ? AND status = ?').get(m.id, s) as { n: number }).n > 0;
    const week = d.db.prepare(
      `SELECT SUM(status = 'succeeded') AS ok, SUM(status = 'failed') AS bad FROM runs
       WHERE automation_id = ? AND finished_at >= ? AND status IN ('succeeded','failed')`,
    ).get(m.id, new Date(now.getTime() - 7 * DAY).toISOString()) as { ok: number | null; bad: number | null };
    const ok = week.ok ?? 0;
    const bad = week.bad ?? 0;
    const next = paused ? null : nextRunAt(m, now, d.config.tz);
    let status: AutomationView['status'] = 'idle';
    if (active('running')) status = 'running';
    else if (active('queued')) status = 'queued';
    else if (paused) status = 'paused';
    else if (isLate(m, now)) status = 'late';
    return {
      id: m.id, name: m.name, description: m.description, sendsExternal: m.sends_external, mode: m.mode, effectiveMode: effectiveMode(m).mode, modeReason: effectiveMode(m).reason,
      paused, pausedUntil: paused ? state?.paused_until ?? null : null, pauseReason: paused ? state?.pause_reason ?? null : null,
      status, lastRun: last ? toSummary(last) : null, nextRunAt: next ? next.toISOString() : null,
      successRate7d: ok + bad === 0 ? null : ok / (ok + bad), triggers: m.triggers, hasConfig: m.config_schema !== undefined, error: null,
    };
  }

  function invalidView(e: LoadError): AutomationView {
    return {
      id: e.folder, name: e.folder, description: '', sendsExternal: false, mode: '', effectiveMode: 'draft', modeReason: null,
      paused: false, pausedUntil: null, pauseReason: null, status: 'invalid',
      lastRun: null, nextRunAt: null, successRate7d: null, triggers: [], hasConfig: false,
      error: e.issues.join('; '),
    };
  }

  return {
    list(): AutomationView[] {
      const ok = d.manifests();
      const taken = new Set(ok.map((m) => m.id));
      const bad = (d.loadErrors?.() ?? []).filter((e) => !taken.has(e.folder)).map(invalidView);
      return [...ok.map(view), ...bad];
    },
    get(id: string): AutomationView | undefined {
      const m = d.manifests().find((x) => x.id === id);
      if (m) return view(m);
      const e = (d.loadErrors?.() ?? []).find((x) => x.folder === id);
      return e ? invalidView(e) : undefined;
    },
    isLate,
  };
}
