import { z } from '@hono/zod-openapi';
import { ID_RE, RUN_ID_RE, TOKEN_ID_RE } from './context.js';
import { SCOPES } from './auth.js';
import { SECRET_NAME_RE } from '../secrets/refs.js';

export const RUN_STATUSES = ['queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled', 'skipped', 'missed', 'lost'] as const;

export const AutomationIdParam = z.object({
  id: z.string().max(64).regex(ID_RE).openapi({ param: { name: 'id', in: 'path' }, example: 'hello-heartbeat' }),
});
export const RunIdParam = z.object({
  id: z.string().regex(RUN_ID_RE).openapi({ param: { name: 'id', in: 'path' }, example: 'run1' }),
});
export const TokenIdParam = z.object({
  id: z.string().regex(TOKEN_ID_RE).openapi({ param: { name: 'id', in: 'path' } }),
});

export const SecretNameParam = z.object({
  name: z.string().max(64).regex(SECRET_NAME_RE).openapi({ param: { name: 'name', in: 'path' }, example: 'openai-key' }),
});
export const SecretInfoSchema = z.object({
  name: z.string(), exists: z.boolean().openapi({ description: 'Present in the local vault.' }),
  usedBy: z.array(z.string()).openapi({ description: 'Automations whose manifest references it.' }),
}).openapi('SecretInfo');

export const OkSchema = z.object({ ok: z.literal(true) }).openapi('Ok');

export const RunSummarySchema = z.object({
  id: z.string(), status: z.enum(RUN_STATUSES), queuedAt: z.string().nullable(), startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(), durationMs: z.number().nullable(), error: z.string().nullable(),
}).openapi('RunSummary');

export const AutomationViewSchema = z.object({
  id: z.string(), name: z.string(), description: z.string(), sendsExternal: z.boolean(), mode: z.string(),
  effectiveMode: z.enum(['draft', 'live']), modeReason: z.string().nullable(),
  paused: z.boolean(), pausedUntil: z.string().nullable(), pauseReason: z.string().nullable(),
  status: z.enum(['idle', 'running', 'queued', 'paused', 'late', 'invalid']),
  lastRun: RunSummarySchema.nullable(), nextRunAt: z.string().nullable(), successRate7d: z.number().nullable(),
  triggers: z.array(z.unknown()), hasConfig: z.boolean(), error: z.string().nullable(),
}).openapi('AutomationView');

/** Execução sem `logPath` (caminho interno). */
export const RunSchema = z.object({
  id: z.string(), automationId: z.string(), trigger: z.string(), status: z.enum(RUN_STATUSES), attempt: z.number(),
  since: z.string().nullable(), mode: z.enum(['draft', 'live']), queuedAt: z.string(), startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(), exitCode: z.number().nullable(), error: z.string().nullable(),
}).openapi('Run');
export const RunDetailSchema = RunSchema.extend({ events: z.array(z.unknown()), eventsTotal: z.number(), eventsOffset: z.number() }).openapi('RunDetail');

export const DashboardSchema = z.object({
  runs24h: z.object({ total: z.number(), succeeded: z.number(), failed: z.number(), cancelled: z.number() }),
  successRate24h: z.number().nullable(), queued: z.number(), running: z.number(), late: z.array(z.string()),
  nextRuns: z.array(z.object({ id: z.string(), at: z.string() })),
  killSwitch: z.object({ engaged: z.boolean(), reason: z.string().optional(), at: z.string().optional() }),
}).openapi('Dashboard');

export const AuditEntrySchema = z.object({
  id: z.number(), ts: z.string(), actor: z.string(), action: z.string(), target: z.string().nullable(), detail: z.unknown(),
}).openapi('AuditEntry');

export const ScopeSchema = z.enum(SCOPES);
export const TokenInfoSchema = z.object({
  id: z.string(), name: z.string(), scopes: z.array(ScopeSchema), createdAt: z.string(),
  lastUsedAt: z.string().nullable(), revokedAt: z.string().nullable(),
}).openapi('TokenInfo');
export const TokenCreatedSchema = TokenInfoSchema.extend({
  token: z.string().openapi({ description: 'Shown once; only its sha256 is stored.' }),
}).openapi('TokenCreated');

export const TOKEN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

export const QueueReasonSchema = z.discriminatedUnion('code', [
  z.object({ code: z.enum(['kill_switch', 'automation_missing', 'automation_invalid', 'paused', 'same_automation_running', 'next_tick']) }),
  z.object({ code: z.literal('not_before'), until: z.string() }),
  z.object({ code: z.literal('lock_busy'), lock: z.string() }),
  z.object({ code: z.literal('global_concurrency'), limit: z.number() }),
]).openapi('QueueReason');
export const QueueItemSchema = RunSchema.extend({
  position: z.number().int().min(1).openapi({ description: '1 = next in line.' }),
  reason: QueueReasonSchema,
}).openapi('QueueItem');

export const SettingsSchema = z.object({
  globalConcurrency: z.number().int(), logRetentionDays: z.number().int(), tz: z.string(), port: z.number().int(),
  editable: z.literal(false).openapi({ description: 'Settings come from HEYAUTO_* environment variables; change them there and restart.' }),
}).openapi('Settings');
