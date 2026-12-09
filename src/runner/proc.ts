import { spawn, spawnSync } from 'node:child_process';
import { psEnv, POWERSHELL_PATH } from '../security/psenv.js';

/** Operações sobre processos do sistema, injetáveis para os testes. */
export interface ProcTools {
  /** Instante de criação do processo (ISO/texto estável), ou null se o pid não existe. */
  startTime(pid: number): Promise<string | null>;
  startTimeSync(pid: number): string | null;
  /** Mata o processo e todos os descendentes. */
  killTreeSync(pid: number): void;
}

const validPid = (pid: number): boolean => Number.isInteger(pid) && pid > 0;

/** No Windows o filho é o PowerShell 5.1: ambiente mínimo, sem PSModulePath do PowerShell 7. */
const childEnv = (): NodeJS.ProcessEnv => (process.platform === 'win32' ? psEnv() : process.env);

function command(pid: number): { cmd: string; args: string[] } {
  if (process.platform === 'win32') {
    return {
      cmd: POWERSHELL_PATH,
      args: ['-NoProfile', '-NonInteractive', '-Command',
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().ToString('o') }`],
    };
  }
  return { cmd: 'ps', args: ['-o', 'lstart=', '-p', String(pid)] };
}

export const realProc: ProcTools = {
  startTime(pid) {
    if (!validPid(pid)) return Promise.resolve(null);
    const { cmd, args } = command(pid);
    return new Promise((resolve) => {
      let out = '';
      const c = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false, env: childEnv() });
      c.stdout.on('data', (b: Buffer) => { out += b.toString('utf8'); });
      c.on('error', () => resolve(null));
      c.on('close', () => resolve(out.trim() || null));
    });
  },
  startTimeSync(pid) {
    if (!validPid(pid)) return null;
    const { cmd, args } = command(pid);
    const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, shell: false, timeout: 15_000, env: childEnv() });
    return r.status === 0 ? r.stdout.trim() || null : null;
  },
  killTreeSync(pid) {
    if (!validPid(pid)) return;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore', timeout: 15_000 });
      return;
    }
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* já terminou */ } }
  },
};
