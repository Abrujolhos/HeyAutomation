/** Nome de um segredo guardado no cofre local (wincred). Sempre minúsculas no disco. */
export const SECRET_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

export type ParsedRef = { provider: 'wincred' | 'bws'; id: string };

/** Nome seguro como nome de ficheiro no Windows: sem `..`, sem ponto no início/fim, sem nomes reservados de dispositivos. */
export function isValidSecretName(name: string): boolean {
  if (!SECRET_NAME_RE.test(name)) return false;
  if (name.includes('..') || name.startsWith('.') || name.endsWith('.')) return false;
  const base = name.split('.')[0] ?? name;
  return !RESERVED.test(base);
}

export function assertSecretName(name: string): void {
  if (!isValidSecretName(name)) {
    throw new Error('invalid secret name (1-64 of A-Z a-z 0-9 . _ -, no "..", no leading/trailing dot, no Windows device names)');
  }
}

export function isValidEnvName(name: string): boolean {
  return ENV_NAME_RE.test(name);
}

export function isUuid(s: string): boolean {
  return UUID_RE.test(s);
}

/** `wincred:<nome>` ou `bws:<uuid>`; qualquer outra coisa devolve null. */
export function parseSecretRef(ref: string): ParsedRef | null {
  const i = ref.indexOf(':');
  if (i < 0) return null;
  const provider = ref.slice(0, i);
  const id = ref.slice(i + 1);
  if (provider === 'wincred') return isValidSecretName(id) ? { provider, id } : null;
  if (provider === 'bws') return isUuid(id) ? { provider, id } : null;
  return null;
}
