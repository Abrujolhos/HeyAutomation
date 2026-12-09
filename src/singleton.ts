import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const LOCK_FILE = 'service.lock';

/**
 * Nome do mutex do SO para esta pasta de dados. No Windows é um named pipe; só um processo o consegue abrir
 * em escuta, e o sistema liberta-o sozinho quando o processo morre (mesmo com kill), por isso nunca fica "velho".
 */
export function singletonPipeName(dataDir: string): string {
  const id = createHash('sha256').update(path.resolve(dataDir).toLowerCase()).digest('hex').slice(0, 16);
  return process.platform === 'win32' ? `\\\\.\\pipe\\heyautomation-${id}` : path.join(tmpdir(), `heyautomation-${id}.sock`);
}

interface PidInfo { pid: number; token: string; startedAt?: string }

function readPid(file: string): PidInfo | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<PidInfo>;
    if (typeof v.pid === 'number' && typeof v.token === 'string') return v as PidInfo; // startedAt pode faltar em ficheiros antigos
  } catch {
    // ausente ou corrupto
  }
  return null;
}

function listen(server: net.Server, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (e: Error): void => reject(e);
    server.once('error', onError);
    server.listen(name, () => { server.off('error', onError); resolve(); });
  });
}

/** Tenta ligar-se ao socket/pipe: aceita ligação = há uma instância viva; ECONNREFUSED/ENOENT = socket órfão. */
export function socketIsLive(name: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const c = net.connect(name);
    const done = (live: boolean): void => { c.destroy(); resolve(live); };
    c.setTimeout(timeoutMs, () => done(true)); // não respondeu mas também não recusou: trata-se como viva (fail-closed)
    c.once('connect', () => done(true));
    c.once('error', (e: NodeJS.ErrnoException) => done(e.code !== 'ECONNREFUSED' && e.code !== 'ENOENT'));
  });
}

/**
 * Instância única por pasta de dados, garantida por um mutex do SO (named pipe) que morre com o processo.
 * `service.lock` com o pid é só informativo (scripts/open.ps1 e stop.ps1): nunca é usado para decidir exclusão.
 */
export async function acquireSingleton(dataDir: string): Promise<{ release(): Promise<void> }> {
  mkdirSync(dataDir, { recursive: true });
  const name = singletonPipeName(dataDir);
  const file = path.join(dataDir, LOCK_FILE);
  const server = net.createServer((s) => s.destroy()); // quem liga só serve para provar que estamos vivos
  if (process.platform !== 'win32') {
    // só se remove um socket unix órfão (de um processo morto); se aceitar ligação, há uma instância viva
    if (await socketIsLive(name)) {
      const held = readPid(file);
      throw new Error(`HeyAutomation is already running${held ? ` (pid ${held.pid})` : ''}; instance mutex ${name}`);
    }
    rmSync(name, { force: true });
  }
  try {
    await listen(server, name);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE') {
      const held = readPid(file);
      throw new Error(`HeyAutomation is already running${held ? ` (pid ${held.pid})` : ''}; instance mutex ${name}`);
    }
    throw e;
  }
  // startedAt ~ hora de criação do processo (stop.ps1 compara com o Win32_Process.CreationDate: um pid reciclado não bate)
  const mine: PidInfo = { pid: process.pid, token: randomBytes(8).toString('hex'), startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString() };
  writeFileSync(file, JSON.stringify(mine));
  return {
    async release(): Promise<void> {
      const cur = readPid(file);
      if (cur && cur.token === mine.token) rmSync(file, { force: true });
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}
