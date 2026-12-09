import { isValidSecretName } from '../../src/secrets/refs.js';
import { SecretError } from '../../src/secrets/types.js';
import type { WincredVault } from '../../src/secrets/wincred.js';

/** Cofre em memória com a mesma interface do wincred, para testes que não precisam de DPAPI. */
export function createMemVault(initial: Record<string, string> = {}): WincredVault & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k.toLowerCase(), v]));
  const ok = (n: string): string => { if (!isValidSecretName(n)) throw new Error('invalid secret name'); return n.toLowerCase(); };
  return {
    name: 'wincred', data,
    async set(n, v) { const k = ok(n); if (v === '') throw new SecretError('secret value is empty', 'invalid'); data.set(k, v); },
    async get(n) { const v = data.get(ok(n)); if (v === undefined) throw new SecretError('secret not found', 'not_found'); return v; },
    remove(n) { return data.delete(ok(n)); },
    list() { return [...data.keys()].sort(); },
    has(n) { return data.has(ok(n)); },
  };
}
