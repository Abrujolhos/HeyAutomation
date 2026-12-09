import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp, type ApiDeps } from './api/app.js';
import { loadConfig, workspaceRoot } from './config.js';
import { ensureWorkspaceGuard } from './workspace.js';
import { migrate, openDb } from './db/db.js';
import { Engine } from './engine/engine.js';
import { makeFatalHandler } from './fatal.js';
import { loadManifests, type LoadError } from './manifest/loader.js';
import type { Manifest } from './manifest/schema.js';
import { backupAutomations, backupDb, pruneBackups, pruneRuns } from './maintenance.js';
import { realProc } from './runner/proc.js';
import { startProcess } from './runner/process.js';
import { checkAcl, makePathGuard } from './security/acl.js';
import { createSecretsRuntime } from './secrets/index.js';
import { Scheduler } from './scheduler/scheduler.js';
import { createServices } from './services/index.js';
import { acquireSingleton } from './singleton.js';

const TICK_MS = 15_000;
const PUMP_MS = 1_000;
const MAINTENANCE_MS = 3_600_000;
const BACKUPS_KEEP = 14;
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const SHUTDOWN_GRACE_MS = 8_000;

function makeLogger(logsDir: string): (msg: string) => void {
  mkdirSync(logsDir, { recursive: true });
  const file = path.join(logsDir, 'service.log');
  try {
    if (statSync(file).size > LOG_MAX_BYTES) renameSync(file, `${file}.1`);
  } catch {
    // sem ficheiro ainda
  }
  return (msg) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
    } catch {
      // o registo nunca derruba o serviço
    }
  };
}

function errText(e: unknown): string {
  return e instanceof Error ? (e.stack ?? e.message) : String(e);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const log = makeLogger(path.join(config.dataDir, 'logs'));
  // erro não tratado: regista, corre o encerramento normal e sai com 1 (um segundo erro força a saída)
  let shutdownFn: ((why: string) => Promise<void>) | undefined;
  const fatal = makeFatalHandler({
    log, shutdown: () => shutdownFn, exit: (c) => process.exit(c),
    setExitCode: (c) => { process.exitCode = c; }, forceAfterMs: SHUTDOWN_GRACE_MS + 7_000,
  });
  process.on('uncaughtException', (e) => { fatal('uncaughtException', errText(e)); });
  process.on('unhandledRejection', (e) => { fatal('unhandledRejection', errText(e)); });

  // as pastas do serviço não podem ser alteráveis por outros utilizadores (executariam código como nós)
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const gate = checkAcl([...new Set([
    config.dataDir, config.automationsDir, config.documentsDir, appDir,
    path.dirname(config.dataDir), path.dirname(config.automationsDir),
  ])]);
  for (const line of gate.messages) { log(line); console.error(line); }
  if (!gate.allow) {
    process.exitCode = 1;
    return;
  }

  for (const w of ensureWorkspaceGuard(workspaceRoot()).warnings) { log(`WARN ${w}`); console.error(w); }

  let lock: { release(): Promise<void> };
  try {
    lock = await acquireSingleton(config.dataDir);
  } catch (e) {
    log(`refused to start: ${(e as Error).message}`);
    console.error((e as Error).message);
    process.exitCode = 1;
    return;
  }

  // a porta liga-se antes de se tocar no estado: se estiver ocupada, esta instância sai sem alterar nada
  let handler: ((req: Request) => Response | Promise<Response>) | undefined;
  const server = serve(
    { fetch: (req: Request) => (handler ? handler(req) : new Response('starting', { status: 503 })), port: config.port, hostname: '127.0.0.1' },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
  } catch (e) {
    const msg = `cannot listen on 127.0.0.1:${config.port}: ${(e as Error).message}`;
    log(`refused to start: ${msg}`);
    console.error(msg);
    process.exitCode = 1;
    await lock.release();
    return;
  }
  log(`listening on http://127.0.0.1:${config.port} (data ${config.dataDir}, automations ${config.automationsDir})`);

  // falha a abrir/migrar a base de dados: fecha a porta, liberta o singleton e sai com código != 0
  let opened: ReturnType<typeof openDb> | undefined;
  try {
    opened = openDb(path.join(config.dataDir, 'db.sqlite'));
    migrate(opened);
  } catch (e) {
    const msg = `cannot open or migrate the database: ${(e as Error).message}`;
    log(`refused to start: ${errText(e)}`);
    console.error(msg);
    process.exitCode = 1;
    try { opened?.close(); } catch { /* ignora */ }
    try { server.close(); (server as { closeIdleConnections?: () => void }).closeIdleConnections?.(); } catch { /* já fechado */ }
    await lock.release();
    return;
  }
  const db = opened as ReturnType<typeof openDb>;

  let manifests: Manifest[] = [];
  let loadErrors: LoadError[] = [];
  const pathGuard = makePathGuard();
  const reload = (): void => {
    try {
      // pastas reais (junctions resolvidas) de cada automação, do cwd e do comando absoluto: uma que falhe fica inválida
      const r = loadManifests(config.automationsDir, {
        pathProblems: pathGuard,
      });
      manifests = r.manifests;
      loadErrors = r.errors;
    } catch (e) {
      log(`manifest reload failed (keeping previous list): ${errText(e)}`);
    }
  };
  reload();

  const now = (): Date => new Date();
  const secrets = createSecretsRuntime({ dataDir: config.dataDir, db });
  const engine = new Engine({
    db, config, secrets: secrets.resolver, manifests: () => manifests, now, start: startProcess, proc: realProc,
    newId: () => `r${Date.now().toString(36)}${randomBytes(4).toString('hex')}`,
    // yaml partido num ciclo: a automação fica indisponível (execuções em fila esperam), não é removida
    unavailable: () => loadErrors.map((e) => e.folder),
  });
  const services = createServices({ db, config, engine, manifests: () => manifests, loadErrors: () => loadErrors, secrets: { vault: secrets.vault, resolver: secrets.resolver } });
  const scheduler = new Scheduler({
    engine, manifests: () => manifests, now,
    state: (id) => {
      const r = db.prepare('SELECT last_success_at FROM automation_state WHERE id = ?').get(id) as { last_success_at: string | null } | undefined;
      return { lastSuccessAt: r?.last_success_at ? new Date(r.last_success_at) : null };
    },
    getSetting: (k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? null,
    setSetting: (k, v) => { db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v); },
    unavailable: () => loadErrors.map((e) => e.folder),
    tz: config.tz,
  });

  const apiDeps: ApiDeps = { services, engine, db, config };
  const app = createApp(apiDeps);
  handler = (req) => app.fetch(req);

  const lost = engine.recoverOrphans();
  if (lost > 0) log(`recovered ${lost} orphan run(s) as lost`);
  scheduler.onBoot(now());
  engine.startTimer(PUMP_MS);
  const tickTimer = setInterval(() => { reload(); scheduler.tick(now()); }, TICK_MS);

  const maintenance = (): void => {
    const backups = path.join(config.dataDir, 'backups');
    const t = now();
    const step = (name: string, fn: () => void): void => {
      try { fn(); } catch (e) { log(`maintenance ${name} failed: ${errText(e)}`); }
    };
    step('backupDb', () => { backupDb(db, backups, t); });
    step('backupAutomations', () => { backupAutomations(config.automationsDir, backups, t); });
    step('pruneBackups', () => { pruneBackups(backups, BACKUPS_KEEP); });
    step('pruneRuns', () => {
      const n = pruneRuns(db, config.dataDir, config.logRetentionDays, t);
      if (n > 0) log(`pruned ${n} old run(s)`);
    });
  };
  maintenance();
  const maintTimer = setInterval(maintenance, MAINTENANCE_MS);

  let stopping = false;
  const shutdown = async (why: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    log(`shutting down (${why})`);
    clearInterval(tickTimer);
    clearInterval(maintTimer);
    // 1) nada novo arranca, 2) a porta fecha, 3) só então se cancelam as execuções em curso
    engine.beginShutdown();
    try { server.close(); (server as { closeIdleConnections?: () => void }).closeIdleConnections?.(); } catch { /* já fechado */ }
    try {
      const running = db.prepare("SELECT id FROM runs WHERE status = 'running'").all() as { id: string }[];
      const cancels = running.map((r) => engine.cancel(r.id, 'service-shutdown').catch(() => undefined));
      await Promise.race([Promise.all(cancels), new Promise((res) => setTimeout(res, SHUTDOWN_GRACE_MS).unref())]);
    } catch (e) {
      log(`shutdown: cancelling runs failed: ${errText(e)}`);
    }
    try { backupDb(db, path.join(config.dataDir, 'backups'), now(), { force: true }); } catch (e) { log(`final db backup failed: ${errText(e)}`); }
    try { db.close(); } catch (e) { log(`db close failed: ${errText(e)}`); }
    await lock.release();
    log('stopped');
    process.exit(process.exitCode ?? 0);
  };
  shutdownFn = shutdown;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(sig, () => { void shutdown(sig); });
  server.on('error', (e: Error) => {
    log(`http server error: ${errText(e)}`);
    process.exitCode = 1;
    void shutdown('http error');
  });
}

main().catch((e: unknown) => {
  console.error(errText(e));
  process.exitCode = 1;
});
