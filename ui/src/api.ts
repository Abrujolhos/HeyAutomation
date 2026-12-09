// Cliente da API REST (Task 7). Cookie de sessão HttpOnly: o browser envia-o sozinho; nunca guardamos segredos aqui.

export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'cancelled' | 'skipped' | 'missed' | 'lost';
export type AutomationStatus = 'idle' | 'running' | 'queued' | 'paused' | 'late' | 'invalid';

export interface RunSummary {
  id: string; status: RunStatus; queuedAt: string | null; startedAt: string | null;
  finishedAt: string | null; durationMs: number | null; error: string | null;
}
export interface AutomationView {
  id: string; name: string; description: string; sendsExternal: boolean; mode: string; effectiveMode: 'draft' | 'live'; modeReason: string | null;
  paused: boolean; pausedUntil: string | null; pauseReason: string | null;
  status: AutomationStatus; lastRun: RunSummary | null; nextRunAt: string | null; successRate7d: number | null;
  triggers: Trigger[]; hasConfig: boolean; error: string | null;
}
export interface Dashboard {
  runs24h: { total: number; succeeded: number; failed: number; cancelled: number };
  successRate24h: number | null; queued: number; running: number; late: string[];
  nextRuns: { id: string; at: string }[];
  killSwitch: { engaged: boolean; reason?: string; at?: string };
}

export type Scope = 'read' | 'run' | 'config' | 'approve' | 'admin';
export const SCOPE_LIST: readonly Scope[] = ['read', 'run', 'config', 'approve', 'admin'];

export type HeyEvent =
  | { type: 'progress'; pct?: number; message: string }
  | { type: 'output'; kind: 'file' | 'link' | 'report'; path?: string; url?: string; title: string }
  | { type: 'summary'; text: string };
export interface RunFull {
  id: string; automationId: string; trigger: string; status: RunStatus; attempt: number; since: string | null; mode: 'draft' | 'live';
  queuedAt: string; startedAt: string | null; finishedAt: string | null; exitCode: number | null; error: string | null;
}
export interface RunDetail extends RunFull { events: HeyEvent[]; eventsTotal?: number; eventsOffset?: number }
export type QueueReason =
  | { code: 'kill_switch' | 'automation_missing' | 'automation_invalid' | 'paused' | 'same_automation_running' | 'next_tick' }
  | { code: 'not_before'; until: string }
  | { code: 'lock_busy'; lock: string }
  | { code: 'global_concurrency'; limit: number };
export interface QueueItem extends RunFull { position: number; reason: QueueReason }
export interface Settings { globalConcurrency: number; logRetentionDays: number; tz: string; port: number; editable: false }
export interface AuditEntry { id: number; ts: string; actor: string; action: string; target: string | null; detail: unknown }
export interface TokenInfo { id: string; name: string; scopes: Scope[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
export interface SecretInfo { name: string; exists: boolean; usedBy: string[] }
export interface ConfigState { schema: Record<string, unknown> | null; values: Record<string, unknown>; version: number }
export interface Trigger { type: 'schedule' | 'at_boot' | 'manual'; cron?: string; tz?: string }

export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter?: number, readonly details?: unknown) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void): void { onUnauthorized = fn; }

async function request<T>(method: string, path: string, body?: unknown, opts: { quiet401?: boolean } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiRequestError(0, 'network', 'Sem ligação ao serviço HeyAutomation.');
  }
  if (!res.ok) {
    let code = 'error';
    let message = `Erro ${res.status}`;
    let details: unknown;
    try {
      const j = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
      code = j.error?.code ?? code;
      message = j.error?.message ?? message;
      details = j.error?.details;
    } catch { /* corpo sem JSON */ }
    if (res.status === 401 && !opts.quiet401) onUnauthorized();
    const ra = Number(res.headers.get('retry-after'));
    throw new ApiRequestError(res.status, code, message, Number.isFinite(ra) && ra > 0 ? ra : undefined, details);
  }
  return (await res.json()) as T;
}

export const api = {
  me: () => request<{ kind: string; actor: string; scopes: string[] }>('GET', '/api/me', undefined, { quiet401: true }),
  login: (user: string, password: string) => request<{ ok: true }>('POST', '/api/login', { user, password }, { quiet401: true }),
  logout: () => request<{ ok: true }>('POST', '/api/logout', {}),
  dashboard: () => request<Dashboard>('GET', '/api/dashboard'),
  automations: () => request<AutomationView[]>('GET', '/api/automations'),
  automation: (id: string) => request<AutomationView>('GET', `/api/automations/${encodeURIComponent(id)}`),
  pause: (id: string, opts: { until?: string; reason?: string } = {}) => request<{ ok: true }>('POST', `/api/automations/${encodeURIComponent(id)}/pause`, opts),
  config: (id: string) => request<ConfigState>('GET', `/api/automations/${encodeURIComponent(id)}/config`),
  saveConfig: (id: string, values: Record<string, unknown>, version: number) =>
    request<{ version: number }>('PUT', `/api/automations/${encodeURIComponent(id)}/config`, { values, version }),
  runs: (q: { automationId?: string; limit?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.automationId) p.set('automationId', q.automationId);
    p.set('limit', String(q.limit ?? 20));
    return request<RunSummary[]>('GET', `/api/runs?${p.toString()}`);
  },
  runDetail: (id: string) => request<RunDetail>('GET', `/api/runs/${encodeURIComponent(id)}`),
  log: (id: string, q: { tail?: number; offset?: number }) => {
    const p = new URLSearchParams();
    if (q.offset !== undefined) p.set('offset', String(q.offset)); else p.set('tail', String(q.tail ?? 300));
    return request<{ text: string; nextOffset: number }>('GET', `/api/runs/${encodeURIComponent(id)}/log?${p.toString()}`);
  },
  cancelRun: (id: string) => request<{ ok: true }>('POST', `/api/runs/${encodeURIComponent(id)}/cancel`, {}),
  queue: () => request<QueueItem[]>('GET', '/api/queue'),
  settings: () => request<Settings>('GET', '/api/settings'),
  audit: (limit: number) => request<AuditEntry[]>('GET', `/api/audit?limit=${limit}`),
  tokens: () => request<TokenInfo[]>('GET', '/api/tokens'),
  createToken: (name: string, scopes: Scope[]) => request<TokenInfo & { token: string }>('POST', '/api/tokens', { name, scopes }),
  revokeToken: (id: string) => request<{ ok: true }>('DELETE', `/api/tokens/${encodeURIComponent(id)}`),
  secrets: () => request<SecretInfo[]>('GET', '/api/secrets'),
  // o valor só vai no corpo do PUT; nunca volta nas respostas
  setSecret: (name: string, value: string) => request<{ ok: true }>('PUT', `/api/secrets/${encodeURIComponent(name)}`, { value }),
  deleteSecret: (name: string) => request<{ ok: true }>('DELETE', `/api/secrets/${encodeURIComponent(name)}?confirm=true`),
  resume: (id: string) => request<{ ok: true }>('POST', `/api/automations/${encodeURIComponent(id)}/resume`, {}),
  run: (id: string) => request<{ runId: string; status: RunStatus; error: string | null }>('POST', `/api/automations/${encodeURIComponent(id)}/run`, {}),
  engageKillSwitch: (reason: string) => request<{ ok: true }>('POST', '/api/killswitch', { reason }),
  releaseKillSwitch: () => request<{ ok: true }>('DELETE', '/api/killswitch'),
};
