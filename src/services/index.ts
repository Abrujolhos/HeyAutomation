import type { AppConfig } from '../config.js';
import type { Db } from '../db/db.js';
import type { Run, RunStatus } from '../engine/types.js';
import type { LoadError } from '../manifest/loader.js';
import type { Manifest } from '../manifest/schema.js';
import type { HeyEvent } from '../runner/process.js';
import { createAudit, type AuditEntry } from './audit.js';
import { createAutomationsService, type AutomationView } from './automations.js';
import { createConfigService } from './configvalues.js';
import { createDashboard, type Dashboard } from './dashboard.js';
import { createRunsService, type RunSummary } from './runs.js';
import { createSecretsService, type SecretsDeps, type SecretsService, type SecretInfo, type SecretCheck } from './secrets.js';

export type { AuditEntry, AutomationView, Dashboard, RunSummary, SecretsService, SecretInfo, SecretCheck };
export { VersionConflictError, ConfigValidationError } from './configvalues.js';

/** Só o que os serviços precisam do Engine (leituras); os comandos de execução ficam no Engine. */
export interface EngineReader {
  isPaused(id: string): boolean;
  killSwitch(): { engaged: boolean; reason?: string; at?: string };
}

export interface ServicesDeps {
  db: Db; config: AppConfig; engine: EngineReader; manifests: () => Manifest[]; now?: () => Date;
  /** Erros de carregamento dos manifestos (pastas inválidas); aparecem na lista como `invalid`. */
  loadErrors?: () => LoadError[];
  /** Cofre e resolvedor de segredos; sem isto só se listam os nomes referenciados pelos manifestos. */
  secrets?: SecretsDeps;
}

export interface Services {
  automations: { list(): AutomationView[]; get(id: string): AutomationView | undefined };
  config: {
    get(id: string): { schema: object | null; values: Record<string, unknown>; version: number };
    set(id: string, values: Record<string, unknown>, actor: string, expectedVersion: number): { version: number };
  };
  runs: {
    /** `before`: id de uma execução (cursor estável, mesmo com `queuedAt` repetido) ou um instante ISO. */
    list(q: { automationId?: string; status?: RunStatus; limit?: number; before?: string }): RunSummary[];
    get(id: string, o?: { limit?: number; offset?: number }): (Run & { events: HeyEvent[]; eventsTotal: number; eventsOffset: number }) | undefined;
    readLog(id: string, o: { tail?: number; offset?: number; maxBytes?: number }): { text: string; nextOffset: number };
    queue(): Run[];
  };
  dashboard(): Dashboard;
  audit: { write(actor: string, action: string, target: string, detail?: unknown): void; list(limit: number): AuditEntry[] };
  secrets: SecretsService;
}

export function createServices(deps: ServicesDeps): Services {
  const now = deps.now ?? (() => new Date());
  const audit = createAudit(deps.db, now);
  const automations = createAutomationsService({
    db: deps.db, config: deps.config, manifests: deps.manifests, now, isPaused: (id) => deps.engine.isPaused(id),
    ...(deps.loadErrors ? { loadErrors: deps.loadErrors } : {}),
  });
  const runs = createRunsService(deps.db, deps.config);
  const config = createConfigService({ db: deps.db, manifests: deps.manifests, now, audit: audit.write });
  const dashboard = createDashboard({
    db: deps.db, manifests: deps.manifests, now, tz: deps.config.tz,
    isPaused: (id) => deps.engine.isPaused(id), isLate: automations.isLate, killSwitch: () => deps.engine.killSwitch(),
  });
  return {
    automations: { list: automations.list, get: automations.get },
    config, runs, dashboard, audit,
    secrets: createSecretsService({ deps: deps.secrets, manifests: deps.manifests, audit: audit.write }),
  };
}
