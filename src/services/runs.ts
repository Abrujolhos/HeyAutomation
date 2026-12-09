import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/db.js';
import type { Run, RunStatus, TriggerKind } from '../engine/types.js';
import type { HeyEvent } from '../runner/process.js';

export interface RunSummary {
  id: string; status: RunStatus; queuedAt: string | null; startedAt: string | null; finishedAt: string | null; durationMs: number | null; error: string | null;
}

export interface RunRow {
  id: string; automation_id: string; trigger: string; status: string; attempt: number;
  since: string | null; mode: string | null; queued_at: string | null; started_at: string | null;
  finished_at: string | null; exit_code: number | null; error: string | null; log_path: string | null;
}

export function toRun(r: RunRow): Run {
  return {
    id: r.id, automationId: r.automation_id, trigger: r.trigger as TriggerKind, status: r.status as RunStatus,
    attempt: r.attempt, since: r.since, mode: r.mode === 'live' ? 'live' : 'draft',
    queuedAt: r.queued_at ?? '', startedAt: r.started_at, finishedAt: r.finished_at,
    exitCode: r.exit_code, error: r.error, logPath: r.log_path ?? '',
  };
}

export function toSummary(r: RunRow): RunSummary {
  const dur = r.started_at && r.finished_at ? Date.parse(r.finished_at) - Date.parse(r.started_at) : null;
  return {
    id: r.id, status: r.status as RunStatus, queuedAt: r.queued_at, startedAt: r.started_at, finishedAt: r.finished_at,
    durationMs: dur !== null && Number.isFinite(dur) ? dur : null, error: r.error,
  };
}

const CHUNK = 64 * 1024;
const MAX_READ = 1024 * 1024; // teto por chamada, qualquer que seja o ficheiro
const DEFAULT_TAIL = 200;
const DEFAULT_EVENTS = 200;
const MAX_EVENTS_PAGE = 500;

/** Byte de continuação UTF-8 (10xxxxxx): não começa um carácter. */
function isCont(b: number | undefined): boolean {
  return b !== undefined && (b & 0xc0) === 0x80;
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function createRunsService(db: Db, config: AppConfig) {
  const row = (id: string) => db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as unknown as RunRow | undefined;

  function readLog(id: string, o: { tail?: number; offset?: number; maxBytes?: number }): { text: string; nextOffset: number } {
    const r = row(id);
    // o caminho vem só da linha da execução, e tem de ficar dentro de dataDir
    if (!r?.log_path) return { text: '', nextOffset: 0 };
    const file = path.resolve(r.log_path);
    if (!isInside(path.resolve(config.dataDir), file)) return { text: '', nextOffset: 0 };
    let fd: number;
    try { fd = openSync(file, 'r'); } catch { return { text: '', nextOffset: 0 }; }
    try {
      const size = fstatSync(fd).size;
      if (o.offset !== undefined && !Number.isNaN(o.offset)) {
        const start = Math.min(Math.max(0, Math.trunc(o.offset)), size);
        const cap = o.maxBytes !== undefined && o.maxBytes >= 1 ? Math.min(MAX_READ, Math.trunc(o.maxBytes)) : MAX_READ;
        // lê até 4 bytes além do teto para saber se o corte cai dentro de um carácter UTF-8
        const buf = Buffer.alloc(Math.min(cap + 4, size - start));
        const got = readSync(fd, buf, 0, buf.length, start);
        const n = Math.min(cap, got);
        let end = n;
        if (start + n < size) {
          const nl = buf.lastIndexOf(0x0a, n - 1);
          if (nl >= 0) end = nl + 1;
          else {
            while (end > 0 && isCont(buf[end])) end--; // recua até à fronteira de um carácter completo
            if (end === 0) { end = n; while (end < got && isCont(buf[end])) end++; } // teto menor que um carácter: avança até ao fim dele
          }
        }
        return { text: buf.subarray(0, end).toString('utf8'), nextOffset: start + end };
      }
      const lines = o.tail !== undefined && Number.isFinite(o.tail) && o.tail >= 1 ? Math.trunc(o.tail) : DEFAULT_TAIL;
      let pos = size;
      let acc = Buffer.alloc(0);
      let found = 0;
      while (pos > 0 && acc.length < MAX_READ) {
        const len = Math.min(CHUNK, pos);
        pos -= len;
        const buf = Buffer.alloc(len);
        readSync(fd, buf, 0, len, pos);
        acc = Buffer.concat([buf, acc]);
        found = 0;
        for (let i = acc.length - 1; i >= 0; i--) if (acc[i] === 0x0a && ++found > lines) break;
        if (found > lines) break;
      }
      let text = acc.toString('utf8');
      if (pos > 0) text = text.slice(text.indexOf('\n') + 1); // primeira linha pode estar cortada
      const all = text.split('\n');
      if (all[all.length - 1] === '') all.pop();
      const out = all.slice(-lines).join('\n');
      let ob = Buffer.from(out === '' ? '' : out + '\n', 'utf8');
      const cap = o.maxBytes !== undefined && o.maxBytes >= 1 ? Math.min(MAX_READ, Math.trunc(o.maxBytes)) : MAX_READ;
      if (ob.length > cap) { // teto também no tail: os últimos `cap` bytes, a começar numa linha (ou carácter) inteira
        let s = ob.length - cap;
        const nl = ob.indexOf(0x0a, s - 1);
        if (nl >= 0 && nl + 1 < ob.length) s = nl + 1;
        else while (s < ob.length && isCont(ob[s])) s++;
        ob = ob.subarray(s);
      }
      return { text: ob.toString('utf8'), nextOffset: size };
    } finally {
      closeSync(fd);
    }
  }

  return {
    list(q: { automationId?: string; status?: RunStatus; limit?: number; before?: string }): RunSummary[] {
      const where: string[] = [];
      const args: (string | number)[] = [];
      if (q.automationId) { where.push('automation_id = ?'); args.push(q.automationId); }
      if (q.status) { where.push('status = ?'); args.push(q.status); }
      if (q.before) {
        const ref = row(q.before);
        if (ref) { // cursor composto (queued_at, rowid): não perde linhas com o mesmo queued_at
          const rid = (db.prepare('SELECT rowid AS rid FROM runs WHERE id = ?').get(q.before) as { rid: number }).rid;
          where.push('(queued_at < ? OR (queued_at = ? AND rowid < ?))');
          args.push(ref.queued_at ?? '', ref.queued_at ?? '', rid);
        } else if (!Number.isNaN(Date.parse(q.before))) {
          where.push('queued_at < ?'); args.push(q.before);
        } else {
          return [];
        }
      }
      const limit = Math.max(1, Math.min(Math.trunc(q.limit ?? 50) || 50, 500));
      const rows = db.prepare(
        `SELECT * FROM runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY queued_at DESC, rowid DESC LIMIT ?`,
      ).all(...args, limit) as unknown as RunRow[];
      return rows.map(toSummary);
    },
    /**
     * Execução com eventos paginados. Sem `offset`: os últimos `limit` (200 por defeito) mais os `output`/`summary`
     * anteriores a esse troço (para a UI continuar a mostrar relatórios e resumo). Com `offset`: página exata
     * [offset, offset+limit). `eventsTotal` é o número de eventos guardados (máx. 500 por execução).
     */
    get(id: string, o: { limit?: number; offset?: number } = {}): (Run & { events: HeyEvent[]; eventsTotal: number; eventsOffset: number }) | undefined {
      const r = row(id);
      if (!r) return undefined;
      const limit = Math.max(1, Math.min(Math.trunc(o.limit ?? DEFAULT_EVENTS) || DEFAULT_EVENTS, MAX_EVENTS_PAGE));
      const total = (db.prepare('SELECT COUNT(*) AS n FROM run_events WHERE run_id = ?').get(id) as { n: number }).n;
      const explicit = o.offset !== undefined && Number.isFinite(o.offset);
      const offset = explicit ? Math.max(0, Math.trunc(o.offset as number)) : Math.max(0, total - limit);
      const page = db.prepare('SELECT id, payload FROM run_events WHERE run_id = ? ORDER BY id LIMIT ? OFFSET ?').all(id, limit, offset) as { id: number; payload: string | null }[];
      let rows = page;
      if (!explicit && offset > 0 && page.length > 0) {
        const pinned = db.prepare("SELECT id, payload FROM run_events WHERE run_id = ? AND type IN ('output','summary') AND id < ? ORDER BY id").all(id, page[0]!.id) as { id: number; payload: string | null }[];
        rows = [...pinned, ...page];
      }
      const events = rows.flatMap((e) => (e.payload ? [JSON.parse(e.payload) as HeyEvent] : []));
      return { ...toRun(r), events, eventsTotal: total, eventsOffset: offset };
    },
    readLog,
    queue(): Run[] {
      return (db.prepare("SELECT * FROM runs WHERE status = 'queued' ORDER BY rowid").all() as unknown as RunRow[]).map(toRun);
    },
  };
}
