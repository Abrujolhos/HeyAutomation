import { Cron } from 'croner';
import type { Engine } from '../engine/engine.js';
import type { Manifest } from '../manifest/schema.js';
import { computeSince } from './since.js';

export interface SchedulerDeps {
  engine: Engine;
  manifests: () => Manifest[];
  state: (id: string) => { lastSuccessAt: Date | null };
  now: () => Date;
  getSetting: (k: string) => string | null;
  setSetting: (k: string, v: string) => void;
  /** Fuso por defeito dos horários sem `tz` e da "data local" do at_boot. */
  tz: string;
  /** Ids de automações cujo manifesto não carrega agora; os seus slots não se perdem (ver HELD_PREFIX). */
  unavailable?: () => readonly string[];
}

const LAST_TICK_KEY = 'last_tick_at';
/** `held_tick:<id>`: último tick visto antes de a automação ficar indisponível; quando volta, recupera-se a partir daí. */
const HELD_PREFIX = 'held_tick:';
const MAX_SLOTS = 5000; // teto de slots enumerados (e contados) por automação num tick
const ON_TIME_MS = 2 * 60_000; // tolerância: um slot com menos de 2 min é pontual (schedule); com mais é catchup
const HOUR_MS = 3_600_000;
const ACTOR = 'scheduler';

type ScheduleTrigger = { type: 'schedule'; cron: string; tz?: string };

export class Scheduler {
  private readonly d: SchedulerDeps;
  private readonly tz: string;
  private readonly crons = new Map<string, Cron | null>();

  constructor(deps: SchedulerDeps) {
    this.d = deps;
    this.tz = deps.tz;
  }

  /** Dispara os slots entre o último tick e `now`; vários slots perdidos colapsam numa execução. Nunca lança. */
  tick(now: Date): void {
    try {
      this.process(now);
    } catch {
      // um erro do agendador nunca pode derrubar o serviço
    }
  }

  /** Arranque do serviço: catch-up dentro da janela e at_boot uma vez por dia local. Nunca lança. */
  onBoot(now: Date): void {
    this.tick(now);
    try {
      this.runAtBoot(now);
    } catch {
      // idem
    }
  }

  nextRun(automationId: string, from: Date): Date | null {
    const m = this.d.manifests().find((x) => x.id === automationId);
    if (!m) return null;
    let best: Date | null = null;
    for (const t of this.scheduleTriggers(m)) {
      const c = this.cron(t);
      if (!c) continue;
      let n: Date | null = null;
      try { n = c.nextRun(from); } catch { n = null; }
      if (n && (!best || n.getTime() < best.getTime())) best = n;
    }
    return best;
  }

  // ---------- internos ----------
  private scheduleTriggers(m: Manifest): ScheduleTrigger[] {
    return m.triggers.filter((t): t is ScheduleTrigger => t.type === 'schedule');
  }

  private cron(t: ScheduleTrigger): Cron | null {
    const tz = t.tz ?? this.tz;
    const key = `${tz}|${t.cron}`;
    if (this.crons.has(key)) return this.crons.get(key) ?? null;
    let c: Cron | null = null;
    try { c = new Cron(t.cron, { timezone: tz, paused: true }); } catch { c = null; }
    this.crons.set(key, c);
    return c;
  }

  private blocked(id: string): boolean {
    return this.d.engine.killSwitch().engaged || this.d.engine.isPaused(id);
  }

  private process(now: Date): void {
    const raw = this.d.getSetting(LAST_TICK_KEY);
    const last = raw ? new Date(raw) : null;
    if (!last || Number.isNaN(last.getTime())) {
      this.d.setSetting(LAST_TICK_KEY, now.toISOString());
      return;
    }
    if (now.getTime() <= last.getTime()) return;

    for (const id of this.d.unavailable?.() ?? []) {
      if (!this.d.getSetting(HELD_PREFIX + id)) this.d.setSetting(HELD_PREFIX + id, last.toISOString());
    }
    for (const m of this.d.manifests()) {
      try {
        const heldRaw = this.d.getSetting(HELD_PREFIX + m.id);
        const held = heldRaw ? new Date(heldRaw) : null;
        const from = held && !Number.isNaN(held.getTime()) && held.getTime() < last.getTime() ? held : last;
        this.fireSlots(m, from, now);
        if (heldRaw) this.d.setSetting(HELD_PREFIX + m.id, '');
      } catch {
        // uma automação com problemas não bloqueia as outras
      }
    }
    this.d.setSetting(LAST_TICK_KEY, now.toISOString());
  }

  /** Slots do manifesto em (from, to], ordenados e sem repetidos entre triggers; no máximo `cap`. */
  private slots(m: Manifest, from: Date, to: Date, cap: number): { list: Date[]; truncated: boolean } {
    const seen = new Set<number>();
    let truncated = false;
    for (const t of this.scheduleTriggers(m)) {
      const c = this.cron(t);
      if (!c) continue;
      let cur: Date | null = from;
      for (let i = 0; ; i++) {
        let next: Date | null = null;
        try { next = c.nextRun(cur); } catch { next = null; }
        if (!next || next.getTime() > to.getTime()) break;
        if (i >= cap) { truncated = true; break; }
        seen.add(next.getTime());
        cur = next;
      }
    }
    return { list: [...seen].sort((a, b) => a - b).map((ms) => new Date(ms)), truncated };
  }

  /** Último slot do manifesto em ou antes de `at` (independente do número de slots pelo meio). */
  private latestSlot(m: Manifest, at: Date): Date | null {
    let best: Date | null = null;
    for (const t of this.scheduleTriggers(m)) {
      const c = this.cron(t);
      if (!c) continue;
      let p: Date | undefined;
      try { p = c.previousRuns(1, new Date(at.getTime() + 1))[0]; } catch { p = undefined; }
      if (p && (!best || p.getTime() > best.getTime())) best = p;
    }
    return best;
  }

  private fireSlots(m: Manifest, last: Date, now: Date): void {
    if (this.scheduleTriggers(m).length === 0) return;
    const latest = this.latestSlot(m, now);
    if (!latest || latest.getTime() <= last.getTime()) return; // nenhum slot em (last, now]
    if (this.blocked(m.id)) return; // pausada ou kill switch: nada é agendado nem registado

    const windowMs = Math.max(m.catchup_window_hours * HOUR_MS, ON_TIME_MS);
    const windowStart = new Date(now.getTime() - windowMs);
    const since = () => computeSince({
      lastSuccessAt: this.d.state(m.id).lastSuccessAt, maxWindowHours: m.since.max_window_hours, now,
    });

    // fora da janela: slots em (last, windowStart); só o último e a contagem são registados
    let outside = 0;
    let truncated = false;
    if (windowStart.getTime() > last.getTime()) {
      const lastOut = this.latestSlot(m, new Date(windowStart.getTime() - 1));
      if (lastOut && lastOut.getTime() > last.getTime()) {
        const s = this.slots(m, last, lastOut, MAX_SLOTS);
        outside = s.list.length;
        truncated = s.truncated;
        this.d.engine.recordMissed(m.id, lastOut, since(),
          `${outside}${truncated ? '+' : ''} scheduled slot(s) missed outside the ${m.catchup_window_hours}h catch-up window`);
      }
    }

    // dentro da janela: (max(last, windowStart - 1ms), now]
    const inFrom = windowStart.getTime() > last.getTime() ? new Date(windowStart.getTime() - 1) : last;
    const inWindow = this.slots(m, inFrom, now, 2).list; // basta saber se há 0, 1 ou mais
    if (inWindow.length === 0) return;
    const onTime = inWindow.length === 1 && outside === 0 && now.getTime() - latest.getTime() <= ON_TIME_MS;
    this.d.engine.enqueue(m.id, onTime ? 'schedule' : 'catchup', { actor: ACTOR, since: since(), scheduledFor: latest });
  }

  private localDate(now: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
  }

  private runAtBoot(now: Date): void {
    const today = this.localDate(now);
    for (const m of this.d.manifests()) {
      if (!m.triggers.some((t) => t.type === 'at_boot')) continue;
      try {
        const key = `at_boot_last:${m.id}`;
        if (this.d.getSetting(key) === today) continue;
        if (this.blocked(m.id)) continue; // fica por correr hoje; tenta-se no próximo arranque
        const since = computeSince({
          lastSuccessAt: this.d.state(m.id).lastSuccessAt, maxWindowHours: m.since.max_window_hours, now,
        });
        this.d.engine.enqueue(m.id, 'at_boot', { actor: ACTOR, since, scheduledFor: now });
        this.d.setSetting(key, today);
      } catch {
        // idem
      }
    }
  }
}
