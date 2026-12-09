import path from 'node:path';
import type { Db } from '../db/db.js';
import { createBwsProvider } from './bws.js';
import { createSecretResolver, type SecretResolver } from './resolver.js';
import type { SecretProvider } from './types.js';
import { createWincredVault, type WincredVault } from './wincred.js';

export * from './types.js';
export * from './refs.js';
export { maskPatterns, maskText, createStreamMasker, MIN_MASK_LEN } from './mask.js';
export { createSecretResolver, SecretUnavailableError, type SecretResolver, type SecretLease } from './resolver.js';
export { createWincredVault, type WincredVault } from './wincred.js';

/** Nome (no wincred) do segredo que guarda o token de acesso do Bitwarden Secrets Manager, se não se configurar outro. */
export const DEFAULT_BWS_TOKEN_REF = 'bws-token';
export const SETTING_BWS_PATH = 'secrets.bws_path';
export const SETTING_BWS_TOKEN_REF = 'secrets.bws_token_ref';

export interface SecretsRuntime {
  vault: WincredVault;
  resolver: SecretResolver;
  providers: Record<string, SecretProvider>;
}

export function secretsDir(dataDir: string): string {
  return path.join(dataDir, 'secrets');
}

export function createSecretsRuntime(o: { dataDir: string; db: Db; pathGuard?: (paths: string[]) => Map<string, string> }): SecretsRuntime {
  const setting = (key: string): string | undefined => (o.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  const vault = createWincredVault({ dir: secretsDir(o.dataDir) });
  const bws = createBwsProvider({
    binPath: () => setting(SETTING_BWS_PATH) ?? '',
    pathGuard: o.pathGuard,
    stateDir: path.join(secretsDir(o.dataDir), 'bws-state'),
    token: (signal) => vault.get(setting(SETTING_BWS_TOKEN_REF) || DEFAULT_BWS_TOKEN_REF, signal),
  });
  const providers = { wincred: vault, bws };
  return { vault, providers, resolver: createSecretResolver({ providers }) };
}
