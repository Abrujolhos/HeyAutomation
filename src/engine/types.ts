import type { AppConfig } from '../config.js';
import type { Db } from '../db/db.js';
import type { Manifest } from '../manifest/schema.js';
import type { startProcess } from '../runner/process.js';
import type { ProcTools } from '../runner/proc.js';
import type { SecretResolver } from '../secrets/resolver.js';

export type RunStatus =
  | 'queued' | 'running' | 'waiting_approval' | 'succeeded' | 'failed'
  | 'cancelled' | 'skipped' | 'missed' | 'lost';
export type TriggerKind = 'schedule' | 'at_boot' | 'manual' | 'catchup' | 'retry';

export interface Run {
  id: string;
  automationId: string;
  trigger: TriggerKind;
  status: RunStatus;
  attempt: number;
  since: string | null;
  mode: 'draft' | 'live';
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  logPath: string;
}

export interface EngineDeps {
  db: Db;
  config: AppConfig;
  manifests: () => Manifest[];
  now: () => Date;
  start: typeof startProcess;
  newId: () => string;
  /** Ferramentas de processos do sistema; sem isto o arranque não regista o instante de criação nem mata órfãos. */
  proc?: ProcTools;
  /** Resolve os `secrets` do manifesto antes de arrancar o processo; sem isto, uma automação com segredos falha fechada. */
  secrets?: SecretResolver;
  /** Ids de automações cujo manifesto não carrega agora (yaml partido): ficam indisponíveis, não removidas. */
  unavailable?: () => readonly string[];
}
