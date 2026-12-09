import { homedir } from 'node:os';
import { join } from 'node:path';

export interface AppConfig {
  dataDir: string;
  automationsDir: string;
  documentsDir: string;
  port: number;
  tz: string;
  globalConcurrency: number;
  logRetentionDays: number;
}

function int(name: string, value: string | undefined, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, got "${value}"`);
  }
  return n;
}

function timezone(value: string | undefined, fallback: string): string {
  const tz = value || fallback;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
  } catch {
    throw new Error(`HEYAUTO_TZ is not a valid IANA time zone, got "${tz}"`);
  }
  return tz;
}

/** Root of the HeyAutomation workspace: HEYAUTO_HOME, else <user profile>\HeyAutomation. */
export function workspaceRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.HEYAUTO_HOME || join(homedir(), 'HeyAutomation');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const home = workspaceRoot(env);
  return {
    dataDir: env.HEYAUTO_DATA_DIR || join(home, 'data'),
    automationsDir: env.HEYAUTO_AUTOMATIONS_DIR || join(home, 'automations'),
    documentsDir: env.HEYAUTO_DOCUMENTS_DIR || join(home, 'documents'),
    port: int('HEYAUTO_PORT', env.HEYAUTO_PORT, 4747, 1, 65535),
    tz: timezone(env.HEYAUTO_TZ, 'Europe/Lisbon'),
    globalConcurrency: int('HEYAUTO_GLOBAL_CONCURRENCY', env.HEYAUTO_GLOBAL_CONCURRENCY, 2, 1),
    logRetentionDays: int('HEYAUTO_LOG_RETENTION_DAYS', env.HEYAUTO_LOG_RETENTION_DAYS, 30, 1),
  };
}
