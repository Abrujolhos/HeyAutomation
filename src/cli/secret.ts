import path from 'node:path';
import type { SecretsService } from '../services/secrets.js';
import { isValidSecretName } from '../secrets/refs.js';
import { SETTING_BWS_PATH, SETTING_BWS_TOKEN_REF } from '../secrets/index.js';
import { isExePath, isNetworkOrDevicePath } from '../secrets/bws.js';
import { MAX_SECRET_BYTES } from '../secrets/wincred.js';
import type { CliIo } from './init.js';

const USAGE = `usage: heyauto secret set <name>        value from stdin (pipe) or a hidden prompt; never as an argument
       heyauto secret list              names and state only
       heyauto secret rm <name>
       heyauto secret check <automation-id>
       heyauto secret config [--bws-path <path>] [--bws-token-ref <name>]`;

export interface SecretCliDeps {
  service: SecretsService;
  /** Lê o valor (stdin ou prompt oculto). */
  readValue: () => Promise<string>;
  settings: { get(key: string): string | undefined; set(key: string, value: string): void };
}

/** Todo o stdin, sem a última quebra de linha. Falha se passar do limite. */
export async function readStdinValue(input: NodeJS.ReadableStream = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of input) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as string);
    size += b.length;
    if (size > MAX_SECRET_BYTES + 2) throw new Error(`secret value too large (max ${MAX_SECRET_BYTES} bytes)`);
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

export async function runSecret(args: string[], d: SecretCliDeps, io: CliIo): Promise<number> {
  const [sub, ...rest] = args;
  const nameArg = (): string | null => {
    if (rest.length !== 1 || rest[0]!.startsWith('-')) return null;
    return rest[0]!;
  };
  if (sub === 'set') {
    if (rest.length !== 1 || rest[0]!.startsWith('-')) {
      io.err('heyauto secret set takes only the name. The value is never accepted as an argument: pipe it to stdin or type it at the hidden prompt.');
      return 2;
    }
    const name = rest[0]!;
    if (!isValidSecretName(name)) { io.err('invalid secret name (1-64 of A-Z a-z 0-9 . _ -, no "..", no Windows device names)'); return 2; }
    let value: string;
    try { value = await d.readValue(); } catch (e) { io.err(e instanceof Error ? e.message : 'could not read the value'); return 1; }
    if (value === '') { io.err('empty value: nothing stored'); return 1; }
    try {
      await d.service.set(name, value, 'cli');
    } catch (e) {
      io.err(`could not store the secret: ${e instanceof Error ? e.message : 'error'}`);
      return 1;
    }
    io.out(`Secret '${name.toLowerCase()}' stored.`);
    return 0;
  }
  if (sub === 'list') {
    if (rest.length) { io.err(USAGE); return 2; }
    const all = d.service.list();
    if (all.length === 0) io.out('(no secrets)');
    for (const s of all) io.out(`${s.name}  ${s.exists ? 'stored' : 'MISSING'}  ${s.usedBy.length ? s.usedBy.join(',') : '-'}`);
    return 0;
  }
  if (sub === 'rm') {
    const name = nameArg();
    if (!name || !isValidSecretName(name)) { io.err(USAGE); return 2; }
    if (!d.service.remove(name, 'cli')) { io.err('no such secret'); return 1; }
    io.out(`Secret '${name.toLowerCase()}' removed.`);
    return 0;
  }
  if (sub === 'check') {
    const id = nameArg();
    if (!id) { io.err(USAGE); return 2; }
    let results;
    try { results = await d.service.check(id); } catch (e) { io.err(e instanceof Error ? e.message : 'error'); return 1; }
    if (results.length === 0) io.out('(this automation declares no secrets)');
    for (const r of results) io.out(`${r.env}  ${r.ref}  ${r.ok ? 'ok' : 'FAILED'}`);
    return results.every((r) => r.ok) ? 0 : 1;
  }
  if (sub === 'config') {
    const updates: [string, string][] = [];
    for (let i = 0; i < rest.length; i += 2) {
      const flag = rest[i];
      const val = rest[i + 1];
      if (val === undefined || val.startsWith('--')) { io.err(USAGE); return 2; }
      if (flag === '--bws-path') {
        if (val === '' || val.includes('\0') || val.length > 400) { io.err('invalid bws path'); return 2; }
        if (isNetworkOrDevicePath(val)) { io.err('network (UNC) and device paths (\\\\server\\share, \\\\?\\, \\\\.\\) are not allowed for the bws path: use a local drive path'); return 2; }
        if (!isExePath(val)) { io.err('the bws path must point to a .exe file (e.g. C:\\Tools\\bws.exe)'); return 2; }
        if (!path.isAbsolute(val)) { io.err('the bws path must be absolute (e.g. C:\\Tools\\bws.exe), in a folder that other users cannot write to'); return 2; }
        updates.push([SETTING_BWS_PATH, val]);
      } else if (flag === '--bws-token-ref') {
        if (!isValidSecretName(val)) { io.err('invalid secret name for the bws token'); return 2; }
        updates.push([SETTING_BWS_TOKEN_REF, val.toLowerCase()]);
      } else { io.err(USAGE); return 2; }
    }
    for (const [k, v] of updates) d.settings.set(k, v);
    io.out(`${SETTING_BWS_PATH} = ${d.settings.get(SETTING_BWS_PATH) ?? '(unset: bws provider unavailable)'}`);
    io.out(`${SETTING_BWS_TOKEN_REF} = ${d.settings.get(SETTING_BWS_TOKEN_REF) ?? '(unset: bws-token)'}`);
    return 0;
  }
  io.err(USAGE);
  return 2;
}
