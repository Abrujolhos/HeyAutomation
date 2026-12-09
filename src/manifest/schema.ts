import { statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { Cron } from 'croner';
import type { Ajv } from 'ajv';
import { createAjv } from './ajv.js';
import { isValidEnvName, parseSecretRef } from '../secrets/refs.js';

export type Trigger =
  | { type: 'schedule'; cron: string; tz?: string }
  | { type: 'at_boot' }
  | { type: 'manual' };

export interface Manifest {
  id: string; name: string; description: string; kind: 'script'
  command: string; args: string[]; cwd: string; env: Record<string, string>; external: boolean
  triggers: Trigger[]; sends_external: boolean; mode: 'approval' | 'auto' | 'draft_only'; auto_confirmed: boolean
  timeout_sec: number; retry: { limit: number; interval_sec: number; jitter: number }
  concurrency: 1; overlap: 'skip' | 'queue'; locks: string[]
  since: { max_window_hours: number | null }; catchup_window_hours: number
  /** ENV_NAME -> `wincred:<nome>` | `bws:<uuid>`; resolvidos só no processo filho. */
  secrets?: Record<string, string>
  config_schema?: object; config_defaults?: Record<string, unknown>
  selftest?: { command: string; args: string[] }
}

export class ManifestError extends Error {
  issues: string[];
  constructor(issues: string[]) {
    super(`Invalid manifest: ${issues.join('; ')}`);
    this.name = 'ManifestError';
    this.issues = issues;
  }
}

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const triggerSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('schedule'), cron: z.string().min(1), tz: z.string().min(1).optional() }),
  z.strictObject({ type: z.literal('at_boot') }),
  z.strictObject({ type: z.literal('manual') }),
]);

const manifestSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1).max(200),
  kind: z.literal('script').default('script'),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  cwd: z.string().min(1).default('.'),
  env: z.record(z.string(), z.string()).default({}),
  external: z.boolean().default(false),
  triggers: z.array(triggerSchema).default([]),
  sends_external: z.boolean().default(false),
  mode: z.enum(['approval', 'auto', 'draft_only']).default('draft_only'),
  auto_confirmed: z.boolean().default(false),
  timeout_sec: z.number().int().min(1).max(86400),
  retry: z.strictObject({
    limit: z.number().int().min(0).default(0),
    interval_sec: z.number().int().min(0).default(60),
    jitter: z.number().min(0).default(0),
  }).default({ limit: 0, interval_sec: 60, jitter: 0 }),
  concurrency: z.literal(1).default(1),
  overlap: z.enum(['skip', 'queue']).default('skip'),
  locks: z.array(z.string().min(1)).default([]),
  since: z.strictObject({ max_window_hours: z.number().positive().nullable().default(null) })
    .default({ max_window_hours: null }),
  catchup_window_hours: z.number().positive().default(24),
  secrets: z.record(z.string(), z.string()).default({}),
  config_schema: z.record(z.string(), z.unknown()).optional(),
  config_defaults: z.record(z.string(), z.unknown()).optional(),
  selftest: z.strictObject({ command: z.string().min(1), args: z.array(z.string()).default([]) }).optional(),
});

const fmt = (p: ReadonlyArray<PropertyKey>, msg: string) => (p.length ? `${p.map(String).join('.')}: ${msg}` : msg);

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh']);

function commandIssues(command: string, external: boolean, label: string): string[] {
  if (command.includes(String.fromCharCode(0))) return [`${label}: must not contain NUL characters`];
  const out: string[] = [];
  if (/\s/.test(command)) {
    let ok = false;
    try { ok = path.isAbsolute(command) && statSync(command).isFile(); } catch { /* not a file */ }
    if (!ok) out.push(`${label}: contains whitespace; give the executable in command and its arguments in args (array), or use an absolute path to an existing file`);
  }
  if (!external) {
    const base = (command.split(/[\\/]/).pop() ?? '').toLowerCase();
    if (SHELLS.has(base.replace(/\.exe$/, ''))) out.push(`${label}: shell interpreters are not allowed (run the script directly)`);
    else if (/\.(bat|cmd)$/.test(base)) out.push(`${label}: .bat/.cmd files are not allowed`);
  }
  return out;
}

export function parseManifest(raw: unknown, folderName: string, automationsDir: string): Manifest {
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ManifestError(parsed.error.issues.map((i) => fmt(i.path, i.message)));
  }
  const m = parsed.data;
  const issues: string[] = [];

  if (!KEBAB.test(m.id)) issues.push('id: must be kebab-case (a-z, 0-9, hyphens)');
  if (m.id !== folderName) issues.push(`id: must equal the folder name '${folderName}' (got '${m.id}')`);

  commandIssues(m.command, m.external, 'command').forEach((i) => issues.push(i));
  if (m.selftest) commandIssues(m.selftest.command, m.external, 'selftest.command').forEach((i) => issues.push(i));

  for (const key of Object.keys(m.env)) {
    if (/^HEYAUTO_/i.test(key)) issues.push(`env.${key}: HEYAUTO_ variables are reserved for the runtime contract`);
  }

  const envKeys = new Set(Object.keys(m.env).map((k) => k.toUpperCase()));
  const seen = new Set<string>();
  for (const [name, ref] of Object.entries(m.secrets)) {
    if (!isValidEnvName(name)) issues.push(`secrets.${name}: not a valid environment variable name`);
    else if (/^HEYAUTO_/i.test(name)) issues.push(`secrets.${name}: HEYAUTO_ variables are reserved for the runtime contract`);
    else if (envKeys.has(name.toUpperCase())) issues.push(`secrets.${name}: collides with env.${name} (names are case-insensitive)`);
    else if (seen.has(name.toUpperCase())) issues.push(`secrets.${name}: differ only in case from another secret (names are case-insensitive)`);
    seen.add(name.toUpperCase());
    // nunca se repete o valor recebido: pode ser um segredo escrito por engano
    if (!parseSecretRef(ref)) issues.push(`secrets.${name}: must be wincred:<name> or bws:<uuid> (never the secret value itself)`);
  }

  m.triggers.forEach((t, i) => {
    if (t.type !== 'schedule') return;
    try { new Cron(t.cron, { paused: true }); } catch (e) {
      issues.push(`triggers.${i}.cron: invalid cron expression (${(e as Error).message})`);
    }
    if (t.tz !== undefined) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: t.tz }); } catch {
        issues.push(`triggers.${i}.tz: invalid IANA time zone '${t.tz}'`);
      }
    }
  });

  if (m.sends_external && m.mode === 'auto' && !m.auto_confirmed) {
    issues.push("mode: 'auto' with sends_external requires auto_confirmed: true");
  }

  const automationDir = path.resolve(automationsDir, folderName);
  const cwd = path.resolve(automationDir, m.cwd);
  const absolute = path.isAbsolute(m.cwd);
  if (!(m.external && absolute)) {
    if (!isInside(automationDir, cwd)) {
      issues.push(absolute
        ? "cwd: absolute path outside the automation's own folder needs external: true"
        : "cwd: relative path must stay inside the automation's own folder (no '..' escapes)");
    }
  }

  if (m.config_schema !== undefined) {
    let validate: ReturnType<Ajv['compile']> | undefined;
    try {
      validate = createAjv().compile(m.config_schema);
    } catch (e) {
      issues.push(`config_schema: not a valid JSON Schema (${(e as Error).message})`);
    }
    if (validate && m.config_defaults !== undefined && !validate(m.config_defaults)) {
      for (const err of validate.errors ?? []) {
        issues.push(`config_defaults${err.instancePath.replace(/\//g, '.')}: ${err.message ?? 'invalid'}`);
      }
    }
  } else if (m.config_defaults !== undefined) {
    issues.push('config_defaults: requires config_schema');
  }

  if (issues.length) throw new ManifestError(issues);
  return { ...m, cwd } as Manifest;
}
