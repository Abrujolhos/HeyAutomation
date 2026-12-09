import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { assertSecretName, isValidSecretName } from './refs.js';
import { SecretError, type SecretProvider } from './types.js';

/** Windows PowerShell 5.1 pelo caminho absoluto de System32 (nunca pelo PATH). */
export const POWERSHELL_PATH = path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
export const MAX_SECRET_BYTES = 16 * 1024;
const HELPER_TIMEOUT_MS = 20_000;
const MAX_HELPER_OUT = 1024 * 1024;
const ENTROPY = 'HeyAutomation/secret/v1';
const WIN_ONLY = 'wincred só funciona em Windows (cofre DPAPI)';

// O valor entra pelo STDIN em base64 (ASCII, sem problemas de codificação da consola) e nunca aparece nos argumentos.
const HEADER = "$ErrorActionPreference='Stop'\nAdd-Type -AssemblyName System.Security\n$b=[Convert]::FromBase64String(([Console]::In.ReadToEnd()).Trim())\n$e=[Text.Encoding]::UTF8.GetBytes('" + ENTROPY + "')\n$s=[Security.Cryptography.DataProtectionScope]::CurrentUser\n";
const PROTECT = HEADER + '[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$e,$s)))';
const UNPROTECT = HEADER + '[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$e,$s)))';

/** Variáveis que o PowerShell precisa para arrancar; nada mais do ambiente do serviço. */
const PS_ENV_KEYS = ['SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME'];
function psEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const want of PS_ENV_KEYS) {
    const k = Object.keys(process.env).find((x) => x.toLowerCase() === want.toLowerCase());
    if (k !== undefined && process.env[k] !== undefined) env[want] = process.env[k];
  }
  return env;
}

export interface WincredOptions {
  /** Pasta dos blobs: `<dataDir>/secrets`. */
  dir: string;
  platform?: NodeJS.Platform;
  /** Só para testes (observar argumentos e ambiente). */
  spawnImpl?: typeof spawn;
  timeoutMs?: number;
}

export interface WincredVault extends SecretProvider {
  name: 'wincred';
  set(name: string, value: string, signal?: AbortSignal): Promise<void>;
  /** true se existia. */
  remove(name: string): boolean;
  /** Nomes (minúsculas), ordenados. */
  list(): string[];
  has(name: string): boolean;
}

export function createWincredVault(o: WincredOptions): WincredVault {
  const platform = o.platform ?? process.platform;
  const spawnFn = o.spawnImpl ?? spawn;
  const timeoutMs = o.timeoutMs ?? HELPER_TIMEOUT_MS;
  const fileOf = (name: string): string => path.join(o.dir, `${name.toLowerCase()}.bin`);

  function runHelper(script: string, stdin: string, signal?: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (signal?.aborted) { reject(new SecretError('wincred: cancelled', 'provider_error')); return; }
      const enc = Buffer.from(script, 'utf16le').toString('base64');
      let child: ReturnType<typeof spawn>;
      try {
        child = spawnFn(POWERSHELL_PATH, ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], {
          shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: psEnv(),
        });
      } catch {
        reject(new SecretError('wincred: could not start PowerShell'));
        return;
      }
      let out = '';
      let settled = false;
      const done = (err?: SecretError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err); else resolve(out.trim());
      };
      const kill = (): void => { try { child.kill(); } catch { /* já terminou */ } };
      const timer = setTimeout(() => { kill(); done(new SecretError('wincred: helper timed out', 'timeout')); }, timeoutMs);
      const onAbort = (): void => { kill(); done(new SecretError('wincred: cancelled')); };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout?.on('data', (c: Buffer) => { if (out.length < MAX_HELPER_OUT) out += c.toString('latin1'); });
      child.stderr?.on('data', () => { /* nunca se repete: pode ter texto do sistema */ });
      child.on('error', () => done(new SecretError('wincred: could not start PowerShell')));
      child.on('close', (code) => { if (code === 0 && out.trim() !== '') done(); else done(new SecretError(`wincred: helper failed (exit ${code ?? 'null'})`)); });
      child.stdin?.on('error', () => { /* EPIPE: o 'close' decide */ });
      child.stdin?.end(stdin);
    });
  }

  return {
    name: 'wincred',

    async set(name, value, signal) {
      assertSecretName(name);
      if (value === '') throw new SecretError('secret value is empty', 'invalid');
      const bytes = Buffer.from(value, 'utf8');
      if (bytes.length > MAX_SECRET_BYTES) throw new SecretError(`secret value too large (max ${MAX_SECRET_BYTES} bytes)`, 'invalid');
      if (platform !== 'win32') throw new SecretError(WIN_ONLY, 'unsupported');
      const blob = Buffer.from(await runHelper(PROTECT, bytes.toString('base64'), signal), 'base64');
      if (blob.length === 0) throw new SecretError('wincred: empty result');
      mkdirSync(o.dir, { recursive: true });
      const tmp = path.join(o.dir, `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
      try {
        writeFileSync(tmp, blob);
        renameSync(tmp, fileOf(name));
      } finally {
        rmSync(tmp, { force: true });
      }
    },

    async get(name, signal) {
      assertSecretName(name);
      if (platform !== 'win32') throw new SecretError(WIN_ONLY, 'unsupported');
      let blob: Buffer;
      try {
        blob = readFileSync(fileOf(name));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new SecretError('secret not found', 'not_found');
        throw new SecretError('wincred: could not read the secret file');
      }
      const plain = Buffer.from(await runHelper(UNPROTECT, blob.toString('base64'), signal), 'base64').toString('utf8');
      if (plain === '') throw new SecretError('wincred: empty result');
      return plain;
    },

    remove(name) {
      assertSecretName(name);
      try { unlinkSync(fileOf(name)); return true; } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw new SecretError('wincred: could not remove the secret file');
      }
    },

    list() {
      if (!existsSync(o.dir)) return [];
      return readdirSync(o.dir)
        .filter((n) => n.endsWith('.bin'))
        .map((n) => n.slice(0, -4))
        .filter((n) => isValidSecretName(n))
        .sort();
    },

    has(name) {
      assertSecretName(name);
      return existsSync(fileOf(name));
    },
  };
}
