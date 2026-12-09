import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseEventLine, type HeyEvent } from './events.js';
import { createStreamMasker, maskPatterns } from '../secrets/mask.js';

export type { HeyEvent } from './events.js';
export { parseEventLine } from './events.js';

export interface RunProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutSec: number;
  logFile: string;
  onEvent: (e: HeyEvent) => void;
  maxLogBytes?: number; // por defeito 20 MiB
  /** Valores de segredos a esconder (`***`) no log, nos eventos e na linha de erro; os de menos de 6 caracteres ignoram-se. */
  maskValues?: string[];
}
export interface RunProcessResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  truncated: boolean;
  durationMs: number;
  /** Primeira linha não vazia escrita em stderr (cortada), para explicar uma falha sem abrir o log. */
  stderrLine?: string;
}
export interface RunHandle {
  pid: number | undefined;
  cancel(reason: string): Promise<void>;
  result: Promise<RunProcessResult>;
}

const DEFAULT_MAX_LOG = 20 * 1024 * 1024;
const MAX_PENDING_CHARS = 64 * 1024; // linha sem quebra: parte-se aqui para não crescer sem limite
const CONTROL_RESERVE = 4096; // bytes além de maxLogBytes só para linhas [heyauto] de controlo

export type KillFn = (pid: number, signal: NodeJS.Signals | 0) => void;

/**
 * Fora do Windows o filho corre num grupo de processos próprio (detached): mata-se o grupo inteiro
 * (`kill(-pid)`), primeiro com SIGTERM e, se ainda houver membros vivos após `graceMs`, com SIGKILL.
 */
export async function killProcessGroup(pid: number, kill: KillFn = (p, sig) => process.kill(p, sig), graceMs = 2000, pollMs = 50): Promise<void> {
  const groupAlive = () => {
    try { kill(-pid, 0); return true; } catch { return false; }
  };
  try { kill(-pid, 'SIGTERM'); } catch { /* grupo já terminou */ }
  const deadline = Date.now() + graceMs;
  while (groupAlive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, pollMs));
  if (groupAlive()) {
    try { kill(-pid, 'SIGKILL'); } catch { /* já terminou */ }
  }
}

function killTree(pid: number): Promise<void> {
  if (process.platform !== 'win32') return killProcessGroup(pid);
  return new Promise((resolve) => {
    const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    k.on('error', () => resolve());
    k.on('close', () => resolve());
  });
}

export function startProcess(o: RunProcessOptions): RunHandle {
  const started = Date.now();
  const maxLog = o.maxLogBytes ?? DEFAULT_MAX_LOG;
  mkdirSync(dirname(o.logFile), { recursive: true });
  const fd = openSync(o.logFile, 'w');
  let written = 0;
  let truncated = false;
  let timedOut = false;
  let cancelled = false;
  let finished = false;

  let fdOpen = true;
  const writeRaw = (buf: Buffer) => {
    if (!fdOpen) return;
    writeSync(fd, buf);
    written += buf.length;
  };
  // linhas de controlo [heyauto] escrevem-se sempre, dentro de uma pequena reserva além de maxLogBytes
  const writeControl = (text: string) => {
    const buf = Buffer.from(text + '\n', 'utf8');
    if (written + buf.length > maxLog + CONTROL_RESERVE) return;
    writeRaw(buf);
  };
  const writeLog = (text: string) => {
    if (truncated) return;
    const buf = Buffer.from(text + '\n', 'utf8');
    if (written + buf.length > maxLog) {
      truncated = true;
      writeControl(`[heyauto] log truncated at ${maxLog} bytes`);
      return;
    }
    writeRaw(buf);
  };

  const handleLine = (line: string) => {
    const clean = line.endsWith('\r') ? line.slice(0, -1) : line;
    writeLog(clean);
    if (truncated) return; // depois do ponto de truncatura do log já não se processam eventos (um fluxo sem fim não enche a base de dados)
    const ev = parseEventLine(clean);
    if (ev) {
      try {
        o.onEvent(ev);
      } catch {
        /* um handler com erro não pode parar a execução */
      }
    }
  };

  const patterns = maskPatterns(o.maskValues ?? []);
  const makeReader = (onLine?: (line: string) => void) => {
    const decoder = new StringDecoder('utf8');
    const masker = createStreamMasker(patterns);
    let pending = '';
    const handle = (line: string) => {
      onLine?.(line);
      handleLine(line);
    };
    const feed = (text: string) => {
      pending += text;
      let i: number;
      while ((i = pending.indexOf('\n')) >= 0) {
        handle(pending.slice(0, i));
        pending = pending.slice(i + 1);
      }
      while (pending.length > MAX_PENDING_CHARS) {
        let cut = MAX_PENDING_CHARS;
        const last = pending.charCodeAt(cut - 1);
        if (last >= 0xd800 && last <= 0xdbff) cut -= 1; // não partir um par substituto
        handle(pending.slice(0, cut));
        pending = pending.slice(cut);
      }
    };
    return {
      push: (chunk: Buffer) => feed(masker.write(decoder.write(chunk))),
      end: () => {
        feed(masker.write(decoder.end()) + masker.end());
        if (pending.length > 0) handle(pending);
        pending = '';
      },
    };
  };

  let child: ChildProcessByStdio<null, Readable, Readable>;
  try {
    child = spawn(o.command, o.args, {
      cwd: o.cwd,
      env: { ...o.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32', // novo grupo de processos: permite matar os netos
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    // spawn pode lançar de forma síncrona (ex.: .cmd -> EINVAL, NUL no comando)
    writeControl(`[heyauto] failed to start: ${e instanceof Error ? e.message : String(e)}`);
    fdOpen = false;
    closeSync(fd);
    return {
      pid: undefined,
      async cancel() {},
      result: Promise.resolve({ exitCode: null, timedOut: false, cancelled: false, truncated, durationMs: Date.now() - started }),
    };
  }

  // a linha de erro sai do texto já mascarado (nunca do bloco bruto)
  let stderrLine: string | undefined;
  const out = makeReader();
  const err = makeReader((line) => {
    if (stderrLine === undefined && line.trim() !== '') stderrLine = line.trim().slice(0, 300);
  });
  child.stdout.on('data', (c: Buffer) => out.push(c));
  child.stderr.on('data', (c: Buffer) => err.push(c));

  let timer: NodeJS.Timeout | undefined;
  let graceTimer: NodeJS.Timeout | undefined;

  const result = new Promise<RunProcessResult>((resolve) => {
    let exitCode: number | null = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      out.end();
      err.end();
      fdOpen = false;
      closeSync(fd);
      resolve({ exitCode, timedOut, cancelled, truncated, durationMs: Date.now() - started, ...(stderrLine !== undefined ? { stderrLine } : {}) });
    };
    child.on('error', (e) => {
      writeControl(`[heyauto] failed to start: ${e.message}`);
      finish();
    });
    child.on('exit', (code) => {
      exitCode = code;
      // se um processo órfão ainda segurar os pipes, não esperar para sempre
      graceTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish();
      }, 2000);
    });
    child.on('close', (code) => {
      if (exitCode === null) exitCode = code;
      finish();
    });
  });

  const kill = async () => {
    if (child.pid !== undefined && !finished) await killTree(child.pid);
  };

  timer = setTimeout(() => {
    timedOut = true;
    writeControl(`[heyauto] timeout after ${o.timeoutSec}s, killing process tree`);
    void kill();
  }, o.timeoutSec * 1000);

  return {
    pid: child.pid,
    async cancel(reason: string) {
      if (finished) return;
      cancelled = true;
      writeControl(`[heyauto] cancelled: ${reason}`);
      await kill();
      await result;
    },
    result,
  };
}
