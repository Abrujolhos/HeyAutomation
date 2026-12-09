import { createAjv } from '../manifest/ajv.js';
import type { Db } from '../db/db.js';
import type { Manifest } from '../manifest/schema.js';

export class VersionConflictError extends Error {
  constructor(public readonly expected: number, public readonly actual: number) {
    super(`config version conflict: expected ${expected}, current is ${actual}`);
    this.name = 'VersionConflictError';
  }
}

export class ConfigValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`invalid config: ${issues.join('; ')}`);
    this.name = 'ConfigValidationError';
  }
}

export interface ConfigDeps {
  db: Db;
  manifests: () => Manifest[];
  now: () => Date;
  audit: (actor: string, action: string, target: string, detail?: unknown) => void;
}

export function createConfigService(d: ConfigDeps) {
  const manifest = (id: string): Manifest => {
    const m = d.manifests().find((x) => x.id === id);
    if (!m) throw new Error(`unknown automation '${id}'`);
    return m;
  };
  const stored = (id: string) =>
    d.db.prepare('SELECT json, version FROM config_values WHERE automation_id = ?').get(id) as { json: string; version: number } | undefined;

  return {
    get(id: string): { schema: object | null; values: Record<string, unknown>; version: number } {
      const m = manifest(id);
      const s = stored(id);
      return {
        schema: m.config_schema ?? null,
        values: { ...(m.config_defaults ?? {}), ...(s ? (JSON.parse(s.json) as Record<string, unknown>) : {}) },
        version: s?.version ?? 0,
      };
    },

    set(id: string, values: Record<string, unknown>, actor: string, expectedVersion: number): { version: number } {
      const m = manifest(id);
      if (!m.config_schema) throw new ConfigValidationError(['automation has no config_schema']);
      const validate = createAjv().compile(m.config_schema);
      if (!validate(values)) {
        throw new ConfigValidationError((validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`.trim()));
      }
      const json = JSON.stringify(values);
      const ts = d.now().toISOString();
      d.db.exec('BEGIN IMMEDIATE');
      try {
        const current = stored(id)?.version ?? 0;
        if (current !== expectedVersion) throw new VersionConflictError(expectedVersion, current);
        const version = current + 1;
        d.db.prepare(
          `INSERT INTO config_values (automation_id, json, version, updated_at, updated_by) VALUES (?,?,?,?,?)
           ON CONFLICT(automation_id) DO UPDATE SET json = excluded.json, version = excluded.version,
             updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        ).run(id, json, version, ts, actor);
        d.db.prepare('INSERT INTO config_history (automation_id, json, version, updated_at, updated_by) VALUES (?,?,?,?,?)')
          .run(id, json, version, ts, actor);
        // só as chaves e a versão: os valores podem ser sensíveis e já estão em config_history
        d.audit(actor, 'config.set', id, { version, keys: Object.keys(values) });
        d.db.exec('COMMIT');
        return { version };
      } catch (e) {
        d.db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
