import type { Db } from '../db/db.js';

export interface AuditEntry {
  id: number; ts: string; actor: string; action: string; target: string | null; detail: unknown;
}

interface AuditRow { id: number; ts: string; actor: string; action: string; target: string | null; detail: string | null }

export function createAudit(db: Db, now: () => Date) {
  return {
    write(actor: string, action: string, target: string, detail?: unknown): void {
      db.prepare('INSERT INTO audit_log (ts, actor, action, target, detail) VALUES (?,?,?,?,?)')
        .run(now().toISOString(), actor, action, target, detail === undefined ? null : JSON.stringify(detail));
    },
    list(limit: number): AuditEntry[] {
      const n = Math.max(1, Math.min(Math.trunc(limit) || 50, 1000));
      const rows = db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(n) as unknown as AuditRow[];
      return rows.map((r) => ({
        id: r.id, ts: r.ts, actor: r.actor, action: r.action, target: r.target,
        detail: r.detail === null ? null : (JSON.parse(r.detail) as unknown),
      }));
    },
  };
}
