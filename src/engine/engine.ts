import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Manifest } from '../manifest/schema.js';
import type { HeyEvent, RunHandle, RunProcessResult } from '../runner/process.js';
import { maskPatterns, maskText } from '../secrets/mask.js';
import { SecretUnavailableError } from '../secrets/resolver.js';
import { renderArgs } from './argtemplate.js';
import { effectiveMode } from './mode.js';
import type { EngineDeps, Run, RunStatus, TriggerKind } from './types.js';

export type { EngineDeps, Run, RunStatus, TriggerKind } from './types.js';
export { renderArgs } from './argtemplate.js';

interface RunRow {
  id: string; automation_id: string; trigger: string; status: string; attempt: number;
  since: string | null; mode: string | null; queued_at: string | null; started_at: string | null;
  finished_at: string | null; exit_code: number | null; error: string | null; log_path: string | null;
  not_before: string | null; scheduled_for: string | null;
}
interface StateRow {
  paused: number; paused_until: string | null; pause_reason: string | null;
  consecutive_failures: number; last_success_at: string | null;
}

const BREAKER_LIMIT = 3;
/** Teto de eventos guardados por execução, e de caracteres por campo de texto de um evento. */
export const MAX_EVENTS_PER_RUN = 500;
export const MAX_EVENT_FIELD = 1024;

function capEvent(e: HeyEvent): HeyEvent {
  const cut = (s: string): string => (s.length > MAX_EVENT_FIELD ? s.slice(0, MAX_EVENT_FIELD) : s);
  switch (e.type) {
    case 'progress': return e.pct === undefined ? { type: 'progress', message: cut(e.message) } : { type: 'progress', pct: e.pct, message: cut(e.message) };
    case 'summary': return { type: 'summary', text: cut(e.text) };
    case 'output': {
      const o: HeyEvent = { type: 'output', kind: e.kind, title: cut(e.title) };
      if (e.path !== undefined) o.path = cut(e.path);
      if (e.url !== undefined) o.url = cut(e.url);
      return o;
    }
  }
}
const KILL_KEY = 'kill_switch';
const AUTO_TRIGGERS: ReadonlySet<TriggerKind> = new Set(['schedule', 'at_boot', 'catchup']);

function toRun(r: RunRow): Run {
  return {
    id: r.id, automationId: r.automation_id, trigger: r.trigger as TriggerKind, status: r.status as RunStatus,
    attempt: r.attempt, since: r.since, mode: r.mode === 'live' ? 'live' : 'draft',
    queuedAt: r.queued_at ?? '', startedAt: r.started_at, finishedAt: r.finished_at,
    exitCode: r.exit_code, error: r.error, logPath: r.log_path ?? '',
  };
}

export type QueueReason =
  | { code: 'kill_switch' | 'automation_missing' | 'automation_invalid' | 'paused' | 'same_automation_running' | 'next_tick' }
  | { code: 'not_before'; until: string }
  | { code: 'lock_busy'; lock: string }
  | { code: 'global_concurrency'; limit: number };

/** `since` manual inválido (no futuro); a API e o MCP devolvem 400 / erro de ferramenta. */
export class InvalidSinceError extends Error {}
/** O serviço está a desligar: não se aceitam nem arrancam execuções novas. */
export class ShuttingDownError extends Error {
  constructor() { super('service is shutting down'); }
}

export class Engine {
  private readonly d: EngineDeps;
  private readonly active = new Map<string, { handle: RunHandle; done: Promise<void> }>();
  private readonly cancelRequested = new Set<string>();
  private readonly pending = new Set<Promise<void>>();
  private readonly eventCounts = new Map<string, number>();
  /** Formas literais dos segredos de cada execução ativa (para mascarar o erro guardado). */
  private readonly maskByRun = new Map<string, string[]>();
  private timer: NodeJS.Timeout | undefined;
  private shuttingDown = false;

  constructor(deps: EngineDeps) {
    this.d = deps;
  }

  /** Liga o intervalo de 1 s que chama pump() (necessário para not_before e arranques tardios). */
  startTimer(intervalMs = 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.pump(), intervalMs);
    this.timer.unref();
  }
  /** A partir daqui pump() e enqueue() ficam inertes: nada novo arranca enquanto se cancelam as execuções em curso. */
  beginShutdown(): void {
    this.shuttingDown = true;
    this.stopTimer();
  }
  stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  // ---------- helpers ----------
  private iso(d: Date = this.d.now()): string { return d.toISOString(); }
  private isInvalid(id: string): boolean { return this.d.unavailable?.().includes(id) ?? false; }
  private manifest(id: string): Manifest | undefined { return this.d.manifests().find((m) => m.id === id); }
  private runRow(id: string): RunRow | undefined {
    return this.d.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined;
  }
  private audit(actor: string, action: string, target: string, detail?: unknown): void {
    this.d.db.prepare('INSERT INTO audit_log (ts, actor, action, target, detail) VALUES (?,?,?,?,?)')
      .run(this.iso(), actor, action, target, detail === undefined ? null : JSON.stringify(detail));
  }
  private state(id: string): StateRow {
    this.d.db.prepare('INSERT OR IGNORE INTO automation_state (id) VALUES (?)').run(id);
    return this.d.db.prepare('SELECT * FROM automation_state WHERE id = ?').get(id) as unknown as StateRow;
  }
  isPaused(id: string): boolean {
    const s = this.state(id);
    if (!s.paused) return false;
    if (s.paused_until && new Date(s.paused_until).getTime() <= this.d.now().getTime()) return false;
    return true;
  }
  private modeFor(m: Manifest): 'draft' | 'live' {
    return effectiveMode(m).mode;
  }
  private insertRun(m: Manifest, trigger: TriggerKind, status: RunStatus, o: {
    since: string | null; scheduledFor: string | null; notBefore?: string | null; attempt?: number;
    parent?: string | null; error?: string | null;
  }): Run {
    const id = this.d.newId();
    const now = this.iso();
    const logPath = path.join(this.d.config.dataDir, 'logs', `${id}.log`);
    this.d.db.prepare(
      `INSERT INTO runs (id, automation_id, trigger, status, attempt, parent_run_id, scheduled_for, not_before,
        queued_at, finished_at, error, since, mode, log_path) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, m.id, trigger, status, o.attempt ?? 1, o.parent ?? null, o.scheduledFor, o.notBefore ?? null,
      now, status === 'skipped' || status === 'missed' ? now : null, o.error ?? null, o.since, this.modeFor(m), logPath);
    return toRun(this.runRow(id) as RunRow);
  }

  // ---------- public API ----------
  enqueue(automationId: string, trigger: TriggerKind, opts: { actor: string; since?: Date | null; scheduledFor?: Date; force?: boolean }): Run {
    if (this.shuttingDown) throw new ShuttingDownError();
    const m = this.manifest(automationId);
    if (!m) throw new Error(this.isInvalid(automationId) ? `automation '${automationId}' is invalid (see its load errors)` : `unknown automation '${automationId}'`);
    let sinceDate = opts.since ?? null;
    if (sinceDate && trigger === 'manual') {
      const nowMs = this.d.now().getTime();
      if (sinceDate.getTime() > nowMs) throw new InvalidSinceError('since is in the future');
      // um `since` manual nunca recua mais do que a janela máxima declarada no manifesto
      if (m.since.max_window_hours !== null) {
        sinceDate = new Date(Math.max(sinceDate.getTime(), nowMs - m.since.max_window_hours * 3_600_000));
      }
    }
    const since = sinceDate ? this.iso(sinceDate) : null;
    const scheduledFor = opts.scheduledFor ? this.iso(opts.scheduledFor) : null;
    const base = { since, scheduledFor };
    const skip = (why: string) => this.insertRun(m, trigger, 'skipped', { ...base, error: why });
    const slotRun = scheduledFor && (trigger === 'schedule' || trigger === 'catchup')
      ? this.d.db.prepare("SELECT id, status FROM runs WHERE automation_id = ? AND scheduled_for = ? AND trigger IN ('schedule','catchup','retry') AND status IN ('running','lost','succeeded','failed') LIMIT 1").get(m.id, scheduledFor) as { id: string; status: string } | undefined
      : undefined;

    let run: Run;
    if (this.killSwitch().engaged) {
      run = skip('kill switch engaged');
    } else if (slotRun) {
      run = skip(`slot already executed by run ${slotRun.id} (${slotRun.status}); not launched again`);
    } else if (this.isPaused(m.id) && !(trigger === 'manual' && opts.force)) {
      run = skip(trigger === 'manual' ? 'automation is paused (manual run needs force)' : 'automation is paused');
    } else {
      const queued = this.d.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE automation_id = ? AND status = 'queued'").get(m.id) as { n: number };
      const running = this.d.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE automation_id = ? AND status = 'running'").get(m.id) as { n: number };
      if (m.overlap === 'skip' && (queued.n > 0 || running.n > 0)) run = skip('overlap: a run is already active or queued');
      else if (m.overlap === 'queue' && queued.n > 0) run = skip('overlap: a run is already queued');
      else run = this.insertRun(m, trigger, 'queued', base);
    }
    if (trigger === 'manual') this.audit(opts.actor, 'run.enqueue', m.id, { runId: run.id, status: run.status, force: !!opts.force });
    this.pump();
    return run;
  }

  /** Regista um slot agendado que ficou fora da janela de catch-up (estado `missed`, nunca executa). */
  recordMissed(automationId: string, scheduledFor: Date, since: Date | null, error: string): Run {
    const m = this.manifest(automationId);
    if (!m) throw new Error(`unknown automation '${automationId}'`);
    return this.insertRun(m, 'schedule', 'missed', {
      since: since ? this.iso(since) : null, scheduledFor: this.iso(scheduledFor), error,
    });
  }

  pump(): void {
    if (this.shuttingDown || this.killSwitch().engaged) return;
    const manifests = this.d.manifests();
    const byId = new Map(manifests.map((m) => [m.id, m]));
    const nowMs = this.d.now().getTime();
    const queued = this.d.db.prepare("SELECT * FROM runs WHERE status = 'queued' ORDER BY rowid").all() as unknown as RunRow[];
    for (const row of queued) {
      if (this.active.size >= this.d.config.globalConcurrency) break;
      const m = byId.get(row.automation_id);
      if (!m) {
        // manifesto que não carrega neste ciclo (yaml partido): a execução espera; só se cancela se a automação deixou de existir
        if (this.isInvalid(row.automation_id)) continue;
        this.finish(row.id, 'cancelled', { error: 'automation no longer exists' });
        continue;
      }
      if (row.not_before && new Date(row.not_before).getTime() > nowMs) continue;
      if (this.isPaused(m.id) && row.trigger !== 'manual') continue;
      if (this.runningOf(m.id) > 0) continue;
      if (m.locks.length && this.lockBusy(m, byId)) continue;
      this.startRun(row, m);
    }
  }

  /** Para cada execução em fila (por ordem): posição e porque ainda não arrancou. Lê o mesmo que o pump, sem alterar nada. */
  queueInfo(): { runId: string; position: number; reason: QueueReason }[] {
    const kill = this.killSwitch().engaged;
    const byId = new Map(this.d.manifests().map((m) => [m.id, m]));
    const nowMs = this.d.now().getTime();
    const rows = this.d.db.prepare("SELECT * FROM runs WHERE status = 'queued' ORDER BY rowid").all() as unknown as RunRow[];
    return rows.map((row, i) => {
      const m = byId.get(row.automation_id);
      let reason: QueueReason;
      if (kill) reason = { code: 'kill_switch' };
      else if (!m) reason = { code: this.isInvalid(row.automation_id) ? 'automation_invalid' : 'automation_missing' };
      else if (row.not_before && new Date(row.not_before).getTime() > nowMs) reason = { code: 'not_before', until: row.not_before };
      else if (this.isPaused(m.id) && row.trigger !== 'manual') reason = { code: 'paused' };
      else if (this.runningOf(m.id) > 0) reason = { code: 'same_automation_running' };
      else if (m.locks.length && this.lockBusy(m, byId)) reason = { code: 'lock_busy', lock: m.locks.join(', ') };
      else if (this.active.size >= this.d.config.globalConcurrency) reason = { code: 'global_concurrency', limit: this.d.config.globalConcurrency };
      else reason = { code: 'next_tick' };
      return { runId: row.id, position: i + 1, reason };
    });
  }

  private runningOf(automationId: string): number {
    let n = 0;
    for (const id of this.active.keys()) if ((this.runRow(id) as RunRow).automation_id === automationId) n++;
    return n;
  }
  private lockBusy(m: Manifest, byId: Map<string, Manifest>): boolean {
    for (const id of this.active.keys()) {
      const other = byId.get((this.runRow(id) as RunRow).automation_id);
      if (other && other.locks.some((l) => m.locks.includes(l))) return true;
    }
    return false;
  }

  private contractEnv(row: RunRow, m: Manifest, runDir: string, docsDir: string, secrets: Record<string, string> = {}): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !/^HEYAUTO_/i.test(k)) env[k] = v;
    }
    for (const [k, v] of Object.entries(m.env)) if (!/^HEYAUTO_/i.test(k)) env[k] = v;
    // segredos: depois do ambiente herdado e do manifesto (nomes do Windows não distinguem maiúsculas)
    for (const [k, v] of Object.entries(secrets)) {
      if (/^HEYAUTO_/i.test(k)) continue;
      for (const existing of Object.keys(env)) if (existing.toLowerCase() === k.toLowerCase()) delete env[existing];
      env[k] = v;
    }
    // o contrato aplica-se por último: nada do manifesto nem dos segredos o pode substituir
    return {
      ...env,
      HEYAUTO_RUN_ID: row.id,
      HEYAUTO_AUTOMATION_ID: m.id,
      HEYAUTO_PARAMS_FILE: path.join(runDir, 'params.json'),
      HEYAUTO_CONFIG_FILE: path.join(runDir, 'config.json'),
      HEYAUTO_SINCE: row.since ?? '',
      HEYAUTO_MODE: row.mode === 'live' ? 'live' : 'draft',
      HEYAUTO_OUT_DIR: path.join(runDir, 'out'),
      HEYAUTO_DOCS_DIR: docsDir,
    };
  }

  private startRun(row: RunRow, m: Manifest): void {
    const startedAt = this.iso();
    // o modo fixado no enqueue pode estar desatualizado (manifesto recarregado): vale o mais restritivo
    const mode: 'draft' | 'live' = row.mode === 'live' && this.modeFor(m) === 'live' ? 'live' : 'draft';
    row.mode = mode;
    this.d.db.prepare("UPDATE runs SET status = 'running', started_at = ?, mode = ? WHERE id = ?").run(startedAt, mode, row.id);
    if (Object.keys(m.secrets ?? {}).length > 0) { this.startWithSecrets(row, m); return; }
    let handle: RunHandle;
    try {
      handle = this.spawnRun(row, m, {});
    } catch (e) {
      this.finish(row.id, 'failed', { error: `could not start: ${e instanceof Error ? e.message : String(e)}`, countFailure: true, noRetry: true });
      return;
    }
    this.track(row, m, handle);
    this.recordPid(row.id, handle.pid);
  }

  /** Prepara os ficheiros da execução e arranca o processo. Lança se não conseguir. */
  private spawnRun(row: RunRow, m: Manifest, secrets: Record<string, string>): RunHandle {
    const runDir = path.join(this.d.config.dataDir, 'runs', row.id);
    const docsDir = path.join(this.d.config.documentsDir, m.id);
    mkdirSync(path.join(runDir, 'out'), { recursive: true });
    mkdirSync(docsDir, { recursive: true });
    const stored = this.d.db.prepare('SELECT json FROM config_values WHERE automation_id = ?').get(m.id) as { json: string } | undefined;
    const config = { ...(m.config_defaults ?? {}), ...(stored ? (JSON.parse(stored.json) as Record<string, unknown>) : {}) };
    writeFileSync(path.join(runDir, 'config.json'), JSON.stringify(config, null, 2));
    const mode = row.mode === 'live' ? 'live' : 'draft';
    writeFileSync(path.join(runDir, 'params.json'), JSON.stringify({
      runId: row.id, automationId: m.id, trigger: row.trigger, attempt: row.attempt,
      since: row.since, mode, scheduledFor: row.scheduled_for,
    }, null, 2));
    const args = renderArgs(m.args, { since: row.since ?? '', mode, run_id: row.id, config });
    const values = Object.values(secrets);
    return this.d.start({
      command: m.command, args, cwd: m.cwd, env: this.contractEnv(row, m, runDir, docsDir, secrets),
      timeoutSec: m.timeout_sec, logFile: row.log_path ?? path.join(this.d.config.dataDir, 'logs', `${row.id}.log`),
      onEvent: (e) => this.recordEvent(row.id, e),
      ...(values.length > 0 ? { maskValues: values } : {}),
    });
  }

  /** Liga o resultado do processo ao estado da execução (e ao `pump`). */
  private track(row: RunRow, m: Manifest, handle: RunHandle): void {
    const done = handle.result.then(
      (r) => {
        let status: RunStatus = 'failed';
        let error: string | null = null;
        if (this.cancelRequested.has(row.id) || r.cancelled) { status = 'cancelled'; error = 'cancelled'; }
        else if (r.timedOut) error = `timeout after ${m.timeout_sec}s`;
        else if (r.exitCode === null) error = 'process failed to start or was terminated';
        else if (r.exitCode === 0) status = 'succeeded';
        else error = r.stderrLine ? `exit code ${r.exitCode}: ${r.stderrLine}` : `exit code ${r.exitCode}`;
        this.finish(row.id, status, { exitCode: r.exitCode, error });
      },
      (e: unknown) => this.finish(row.id, 'failed', { error: `runner error: ${e instanceof Error ? e.message : String(e)}`, countFailure: true }),
    ).finally(() => {
      this.active.delete(row.id);
      this.cancelRequested.delete(row.id);
      this.eventCounts.delete(row.id);
      this.maskByRun.delete(row.id);
      this.pending.delete(done);
      this.pump();
    });
    this.active.set(row.id, { handle, done });
    this.pending.add(done);
  }

  /**
   * Execução com segredos: o estado já é `running` e ocupa a vaga, mas o processo só arranca depois de todos os
   * segredos resolverem (falha fechada: um que falhe termina a execução como `secret_unavailable:<ENV_NAME>`).
   * Cancelar durante a resolução cancela a execução sem nunca arrancar o processo.
   */
  private startWithSecrets(row: RunRow, m: Manifest): void {
    const refs = m.secrets ?? {};
    const ac = new AbortController();
    let real: RunHandle | undefined;
    let settle!: (r: RunProcessResult) => void;
    const result = new Promise<RunProcessResult>((res) => { settle = res; });
    const empty = (cancelled: boolean): RunProcessResult => ({ exitCode: null, timedOut: false, cancelled, truncated: false, durationMs: 0 });
    const proxy: RunHandle = {
      pid: undefined,
      result,
      async cancel(reason: string) {
        if (real) await real.cancel(reason); else ac.abort();
        await result;
      },
    };
    this.track(row, m, proxy);
    void (async () => {
      let lease: Awaited<ReturnType<NonNullable<EngineDeps['secrets']>['acquire']>> | undefined;
      try {
        try {
          if (!this.d.secrets) throw new SecretUnavailableError(Object.keys(refs)[0] ?? '?');
          lease = await this.d.secrets.acquire(refs, ac.signal);
        } catch (e) {
          if (ac.signal.aborted) { settle(empty(true)); return; }
          const env = e instanceof SecretUnavailableError ? e.env : (Object.keys(refs)[0] ?? '?');
          this.finish(row.id, 'failed', { error: `secret_unavailable:${env}`, countFailure: true });
          settle(empty(false));
          return;
        }
        if (ac.signal.aborted) { lease.release(); settle(empty(true)); return; }
        this.maskByRun.set(row.id, maskPatterns(Object.values(lease.values)));
        try {
          real = this.spawnRun(row, m, lease.values);
        } catch (e) {
          lease.release();
          this.finish(row.id, 'failed', { error: `could not start: ${e instanceof Error ? e.message : String(e)}`, countFailure: true, noRetry: true });
          settle(empty(false));
          return;
        }
        this.recordPid(row.id, real.pid);
        const held = lease;
        real.result.then((r) => { held.release(); settle(r); }, () => { held.release(); settle(empty(false)); });
      } catch (e) {
        // falha interna a arrancar com segredos (finish, recordPid...): nunca deixar a promessa rejeitar sem tratamento
        console.error(`[engine] internal error starting run ${row.id}: ${e instanceof Error ? e.message : String(e)}`);
        try { lease?.release(); } catch { /* já libertado */ }
        // esperar que a árvore do filho morra ANTES de libertar a vaga (settle): senão outra execução arrancaria com o filho ainda vivo
        if (real) { try { await real.cancel('internal error'); } catch { /* já terminou */ } }
        try { this.finish(row.id, 'failed', { error: 'internal error starting the run', countFailure: true, noRetry: true }); } catch { /* protegido: a base pode estar indisponível */ }
        settle(empty(false));
      }
    })();
  }

  /**
   * Guarda um evento, com limites: no máximo MAX_EVENTS_PER_RUN por execução e cada campo de texto cortado a
   * MAX_EVENT_FIELD. Com o teto atingido, o novo evento substitui o `progress` mais antigo (ou, se não houver,
   * o mais antigo do mesmo tipo), por isso o último `summary`, os `output` e o último `progress` nunca se perdem.
   */
  /** Guarda o pid já, e o instante de criação do processo logo que o sistema o devolve (assíncrono). */
  private recordPid(runId: string, pid: number | undefined): void {
    if (pid === undefined) return;
    this.d.db.prepare('UPDATE runs SET pid = ? WHERE id = ?').run(pid, runId);
    const proc = this.d.proc;
    if (!proc) return;
    void proc.startTime(pid).then((t) => {
      if (!t) return;
      try { this.d.db.prepare("UPDATE runs SET pid_started = ? WHERE id = ? AND status = 'running'").run(t, runId); } catch { /* base fechada */ }
    }, () => undefined);
  }

  private recordEvent(runId: string, e: HeyEvent): void {
    const ev = capEvent(e);
    let n = this.eventCounts.get(runId);
    if (n === undefined) {
      n = (this.d.db.prepare('SELECT COUNT(*) AS n FROM run_events WHERE run_id = ?').get(runId) as { n: number }).n;
    }
    if (n >= MAX_EVENTS_PER_RUN) {
      const victim = (this.d.db.prepare("SELECT id FROM run_events WHERE run_id = ? AND type = 'progress' ORDER BY id LIMIT 1").get(runId) as { id: number } | undefined)
        ?? (this.d.db.prepare('SELECT id FROM run_events WHERE run_id = ? AND type = ? ORDER BY id LIMIT 1').get(runId, ev.type) as { id: number } | undefined);
      if (!victim) { this.eventCounts.set(runId, n); return; }
      this.d.db.prepare('DELETE FROM run_events WHERE id = ?').run(victim.id);
      n--;
    }
    this.d.db.prepare('INSERT INTO run_events (run_id, ts, type, payload) VALUES (?,?,?,?)').run(runId, this.iso(), ev.type, JSON.stringify(ev));
    this.eventCounts.set(runId, n + 1);
  }

  private finish(runId: string, status: RunStatus, o: { exitCode?: number | null; error?: string | null; countFailure?: boolean; noRetry?: boolean }): void {
    const row = this.runRow(runId);
    if (!row || ['succeeded', 'failed', 'cancelled', 'skipped', 'lost', 'missed'].includes(row.status)) return;
    const now = this.iso();
    const patterns = this.maskByRun.get(runId);
    const error = o.error != null && patterns ? maskText(patterns, o.error) : (o.error ?? null);
    this.d.db.prepare('UPDATE runs SET status = ?, finished_at = ?, exit_code = ?, error = ? WHERE id = ?')
      .run(status, now, o.exitCode ?? null, error, runId);
    const m = this.manifest(row.automation_id);
    if (status === 'succeeded') {
      this.state(row.automation_id);
      this.d.db.prepare('UPDATE automation_state SET consecutive_failures = 0, last_success_at = ? WHERE id = ?').run(now, row.automation_id);
      return;
    }
    if (status !== 'failed') return;
    const s = this.state(row.automation_id);
    const failures = s.consecutive_failures + 1;
    this.d.db.prepare('UPDATE automation_state SET consecutive_failures = ? WHERE id = ?').run(failures, row.automation_id);
    if (failures >= BREAKER_LIMIT) {
      this.applyPause(row.automation_id, 'system', undefined, 'circuit_breaker');
      return;
    }
    if (o.noRetry || !m || this.killSwitch().engaged || this.isPaused(m.id)) return;
    if (row.attempt <= m.retry.limit) {
      const spread = m.retry.interval_sec * 1000 * m.retry.jitter;
      const delay = Math.max(0, m.retry.interval_sec * 1000 + (spread ? (Math.random() * 2 - 1) * spread : 0));
      this.insertRun(m, 'retry', 'queued', {
        since: row.since, scheduledFor: row.scheduled_for, attempt: row.attempt + 1, parent: row.id,
        notBefore: this.iso(new Date(this.d.now().getTime() + delay)),
      });
    }
  }

  async cancel(runId: string, actor: string): Promise<void> {
    const row = this.runRow(runId);
    if (!row) throw new Error(`unknown run '${runId}'`);
    this.audit(actor, 'run.cancel', row.automation_id, { runId });
    await this.cancelOne(row, `cancelled by ${actor}`);
  }
  private async cancelOne(row: RunRow, reason: string): Promise<void> {
    if (row.status === 'queued') {
      this.finish(row.id, 'cancelled', { error: reason });
      return;
    }
    const a = this.active.get(row.id);
    if (row.status !== 'running' || !a) return;
    this.cancelRequested.add(row.id);
    await a.handle.cancel(reason);
    await a.done;
  }

  private applyPause(id: string, actor: string, until: Date | undefined, reason: string): void {
    this.state(id);
    this.d.db.prepare('UPDATE automation_state SET paused = 1, paused_until = ?, pause_reason = ? WHERE id = ?')
      .run(until ? this.iso(until) : null, reason, id);
    this.audit(actor, 'automation.pause', id, { until: until?.toISOString() ?? null, reason });
    const queued = this.d.db.prepare("SELECT * FROM runs WHERE automation_id = ? AND status = 'queued'").all(id) as unknown as RunRow[];
    for (const q of queued) this.finish(q.id, 'cancelled', { error: 'automation paused' });
  }
  pause(automationId: string, actor: string, until?: Date, reason?: string): void {
    this.applyPause(automationId, actor, until, reason ?? 'manual');
  }
  resume(automationId: string, actor: string): void {
    this.state(automationId);
    this.d.db.prepare('UPDATE automation_state SET paused = 0, paused_until = NULL, pause_reason = NULL, consecutive_failures = 0 WHERE id = ?').run(automationId);
    this.audit(actor, 'automation.resume', automationId);
    this.pump();
  }

  async engageKillSwitch(reason: string, actor: string): Promise<void> {
    const at = this.iso();
    this.d.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(KILL_KEY, JSON.stringify({ reason, at }));
    this.audit(actor, 'killswitch.engage', 'global', { reason });
    const rows = this.d.db.prepare("SELECT * FROM runs WHERE status IN ('queued','running')").all() as unknown as RunRow[];
    await Promise.all(rows.map((r) => this.cancelOne(r, `kill switch: ${reason}`)));
  }
  releaseKillSwitch(actor: string): void {
    this.d.db.prepare('DELETE FROM settings WHERE key = ?').run(KILL_KEY);
    this.audit(actor, 'killswitch.release', 'global');
    this.pump();
  }
  killSwitch(): { engaged: boolean; reason?: string; at?: string } {
    const r = this.d.db.prepare('SELECT value FROM settings WHERE key = ?').get(KILL_KEY) as { value: string } | undefined;
    if (!r) return { engaged: false };
    const v = JSON.parse(r.value) as { reason: string; at: string };
    return { engaged: true, reason: v.reason, at: v.at };
  }

  /**
   * Execuções que ficaram `running` sem processo nosso (crash) passam a `lost`; nunca são repetidas, nem o seu
   * slot agendado (ver enqueue). Se o pid ainda existe E o instante de criação coincide com o guardado, mata-se a
   * árvore de processos que sobrou; se não coincide (pid reciclado) ou nunca foi registado, não se mata nada.
   */
  recoverOrphans(): number {
    const rows = this.d.db.prepare("SELECT id, pid, pid_started FROM runs WHERE status = 'running'").all() as { id: string; pid: number | null; pid_started: string | null }[];
    const orphans = rows.filter((r) => !this.active.has(r.id));
    const stmt = this.d.db.prepare("UPDATE runs SET status = 'lost', finished_at = ?, error = ? WHERE id = ?");
    for (const r of orphans) {
      let note = 'service stopped while the run was in progress';
      const proc = this.d.proc;
      if (proc && r.pid !== null) {
        const now = proc.startTimeSync(r.pid);
        if (now === null) {
          // o processo já não existe: nada a matar
        } else if (r.pid_started !== null && now === r.pid_started) {
          proc.killTreeSync(r.pid);
          note += `; leftover process tree (pid ${r.pid}) killed`;
        } else {
          note += `; pid ${r.pid} is alive but ${r.pid_started === null ? 'its creation time was never recorded' : 'was created at a different time (recycled pid)'}, not killed`;
        }
      }
      stmt.run(this.iso(), note, r.id);
    }
    return orphans.length;
  }

  async onIdle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }
}
