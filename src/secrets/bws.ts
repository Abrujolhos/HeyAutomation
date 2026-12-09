import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TAMPER_MASK, makePathGuard } from '../security/acl.js';
import { isUuid } from './refs.js';
import { SecretError, type SecretProvider } from './types.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUT = 1024 * 1024;

export interface BwsOptions {
  /** Caminho ABSOLUTO do `bws` (definição `secrets.bws_path`). Vazio ou relativo: o provider fica indisponível (nunca se procura no PATH). Lido a cada chamada. */
  binPath: () => string;
  /** Guarda de ACL (a mesma das automações): caminho real -> motivo. Corre antes de cada arranque; por omissão `makePathGuard()`. */
  pathGuard?: (paths: string[]) => Map<string, string>;
  /** Guarda dos antecessores da pasta-mãe até à raiz da unidade (só direitos que permitem trocar/apagar/renomear; ver `TAMPER_MASK`). Por omissão `makePathGuard` com essa máscara. */
  ancestorGuard?: (paths: string[]) => Map<string, string>;
  /** `<dataDir>/secrets/bws-state`. */
  stateDir: string;
  /** Devolve o token de acesso (guardado no wincred). */
  token: (signal: AbortSignal) => Promise<string>;
  timeoutMs?: number;
  /** Só para testes: argumentos antes de `secret get` (ex.: o script do falso `bws`). */
  argvPrefix?: string[];
  /** Só para testes: variáveis extra no ambiente do filho. */
  extraEnv?: Record<string, string>;
}

function envVar(name: string): string | undefined {
  const k = Object.keys(process.env).find((x) => x.toLowerCase() === name.toLowerCase());
  return k === undefined ? undefined : process.env[k];
}

/** O `bws` não tem a opção `--state-dir`: o diretório de estado define-se no ficheiro de configuração (`state_dir`). */
function ensureConfig(stateDir: string): string {
  mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, 'config');
  const lit = stateDir.includes("'") ? JSON.stringify(stateDir) : `'${stateDir}'`;
  const text = `[profiles.default]\nstate_dir = ${lit}\n`;
  let current = '';
  try { current = readFileSync(file, 'utf8'); } catch { /* ainda não existe */ }
  if (current !== text) writeFileSync(file, text);
  return file;
}

/**
 * Caminho de rede ou de dispositivo: qualquer um que comece por duas barras (`\\servidor\partilha`, `//x/y`, `\\?\...`,
 * `\\.\...`, incluindo barras mistas). Tocar-lhe (realpath, stat) faz o Windows autenticar-se no servidor (fuga NTLM).
 */
export function isNetworkOrDevicePath(p: string): boolean {
  return /^[\\/]{2}/.test(p);
}

export function isExePath(p: string): boolean {
  return path.extname(p).toLowerCase() === '.exe';
}

/** Todos os antecessores de `dir` (excluindo-o) até à raiz da unidade, inclusive. */
function ancestorsAbove(dir: string): string[] {
  const out: string[] = [];
  for (let d = path.dirname(dir); ; d = path.dirname(d)) {
    out.push(d);
    if (path.dirname(d) === d) break;
  }
  return out;
}

type Guard = (paths: string[]) => Map<string, string>;

/**
 * Valida o executável antes de cada arranque: caminho absoluto, sem rede/dispositivo (antes de qualquer acesso ao disco),
 * `.exe`, existente, ficheiro; o caminho real do binário e da pasta-mãe passam pelo gate de ACL e todos os antecessores
 * até à raiz da unidade pelo gate de antecessores (falha fechada). Devolve o caminho real a executar.
 */
function checkBin(configured: string, guard: Guard, ancestorGuard: Guard): string {
  if (configured === '') throw new SecretError('bws path not configured');
  if (!path.isAbsolute(configured) || configured.includes('\0')) throw new SecretError('bws: path must be absolute (check secrets.bws_path)');
  if (isNetworkOrDevicePath(configured)) throw new SecretError('bws: network and device paths are not allowed');
  if (!isExePath(configured)) throw new SecretError('bws: executable must be a .exe file');
  let real: string;
  try {
    real = realpathSync.native(configured);
    if (isNetworkOrDevicePath(real)) throw new SecretError('bws: network and device paths are not allowed');
    if (!isExePath(real)) throw new SecretError('bws: executable must be a .exe file');
    if (!statSync(real).isFile()) throw new SecretError('bws: executable is not a file');
  } catch (e) {
    if (e instanceof SecretError) throw e;
    throw new SecretError('bws: executable not found (check secrets.bws_path)');
  }
  const dir = path.dirname(real);
  let unsafe: boolean;
  try { unsafe = guard([real, dir]).size > 0 || ancestorGuard(ancestorsAbove(dir)).size > 0; } catch { unsafe = true; }
  if (unsafe) throw new SecretError('bws: executable path not safe');
  return real;
}

export function createBwsProvider(o: BwsOptions): SecretProvider {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const guard = o.pathGuard ?? makePathGuard();
  const ancestorGuard = o.ancestorGuard ?? makePathGuard(undefined, undefined, undefined, undefined, TAMPER_MASK);
  return {
    name: 'bws',
    async get(ref, signal) {
      if (!isUuid(ref)) throw new SecretError('bws: ref must be a secret UUID', 'invalid');
      const bin = checkBin(o.binPath(), guard, ancestorGuard);
      let timedOut = false;
      const timer = new AbortController();
      const t = setTimeout(() => { timedOut = true; timer.abort(); }, timeoutMs);
      const sig = AbortSignal.any([timer.signal, signal]);
      try {
        let token: string;
        try { token = await o.token(sig); } catch { throw new SecretError('bws: access token unavailable'); }
        const config = ensureConfig(o.stateDir);
        const env: Record<string, string> = { BWS_ACCESS_TOKEN: token, BWS_CONFIG_FILE: config, ...(o.extraEnv ?? {}) };
        const sysRoot = envVar('SystemRoot');
        const pathVar = envVar('PATH');
        if (sysRoot !== undefined) env.SystemRoot = sysRoot;
        if (pathVar !== undefined) env.PATH = pathVar;
        return await new Promise<string>((resolve, reject) => {
          let child: ReturnType<typeof spawn>;
          try {
            child = spawn(bin, [...(o.argvPrefix ?? []), 'secret', 'get', ref, '--output', 'json'], {
              shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env,
            });
          } catch {
            reject(new SecretError('bws: could not start the executable (check secrets.bws_path)'));
            return;
          }
          let out = '';
          let settled = false;
          const finish = (fn: () => void): void => { if (!settled) { settled = true; sig.removeEventListener('abort', onAbort); fn(); } };
          const onAbort = (): void => {
            try { child.kill('SIGKILL'); } catch { /* já terminou */ }
            finish(() => reject(new SecretError(timedOut ? 'bws: timed out' : 'bws: cancelled', timedOut ? 'timeout' : 'provider_error')));
          };
          if (sig.aborted) { onAbort(); return; }
          sig.addEventListener('abort', onAbort, { once: true });
          child.stdout?.on('data', (c: Buffer) => { if (out.length < MAX_OUT) out += c.toString('utf8'); });
          child.stderr?.on('data', () => { /* pode conter o token; nunca se guarda nem repete */ });
          child.on('error', () => finish(() => reject(new SecretError('bws: could not start the executable (check secrets.bws_path)'))));
          child.on('close', (code) => finish(() => {
            if (code !== 0) { reject(new SecretError(`bws: failed (exit ${code ?? 'null'})`)); return; }
            let value: unknown;
            try { value = (JSON.parse(out) as { value?: unknown }).value; } catch { reject(new SecretError('bws: unreadable output')); return; }
            if (typeof value !== 'string' || value === '') { reject(new SecretError('bws: secret has no value')); return; }
            resolve(value);
          }));
        });
      } finally {
        clearTimeout(t);
      }
    },
  };
}
