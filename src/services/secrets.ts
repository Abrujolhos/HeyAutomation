import type { Manifest } from '../manifest/schema.js';
import type { SecretResolver } from '../secrets/resolver.js';
import { assertSecretName, parseSecretRef } from '../secrets/refs.js';
import type { WincredVault } from '../secrets/wincred.js';

export interface SecretInfo { name: string; exists: boolean; usedBy: string[] }
export interface SecretCheck { env: string; ref: string; ok: boolean }

export interface SecretsDeps {
  vault: Pick<WincredVault, 'set' | 'remove' | 'list' | 'has'>;
  resolver: SecretResolver;
}

export interface SecretsService {
  /** Nomes do cofre local mais os `wincred:` referenciados por manifestos; só nome e estado, nunca valores. */
  list(): SecretInfo[];
  set(name: string, value: string, actor: string): Promise<void>;
  /** false se não existia. */
  remove(name: string, actor: string): boolean;
  /** Para cada segredo do manifesto: resolve ou não (resolve de verdade e deita o valor fora). */
  check(automationId: string): Promise<SecretCheck[]>;
}

export function createSecretsService(d: {
  deps: SecretsDeps | undefined;
  manifests: () => Manifest[];
  audit: (actor: string, action: string, target: string, detail?: unknown) => void;
}): SecretsService {
  const need = (): SecretsDeps => {
    if (!d.deps) throw new Error('secrets are not configured');
    return d.deps;
  };
  return {
    list() {
      const stored = new Set(d.deps?.vault.list() ?? []);
      const usedBy = new Map<string, Set<string>>();
      for (const m of d.manifests()) {
        for (const ref of Object.values(m.secrets ?? {})) {
          const p = parseSecretRef(ref);
          if (p?.provider !== 'wincred') continue;
          const k = p.id.toLowerCase();
          (usedBy.get(k) ?? usedBy.set(k, new Set()).get(k)!).add(m.id);
        }
      }
      const names = [...new Set([...stored, ...usedBy.keys()])].sort();
      return names.map((name) => ({ name, exists: stored.has(name), usedBy: [...(usedBy.get(name) ?? [])].sort() }));
    },
    async set(name, value, actor) {
      assertSecretName(name);
      await need().vault.set(name, value);
      d.audit(actor, 'secret.set', name.toLowerCase());
    },
    remove(name, actor) {
      assertSecretName(name);
      const removed = need().vault.remove(name);
      if (removed) d.audit(actor, 'secret.rm', name.toLowerCase());
      return removed;
    },
    async check(automationId) {
      const m = d.manifests().find((x) => x.id === automationId);
      if (!m) throw new Error(`unknown automation '${automationId}'`);
      const out: SecretCheck[] = [];
      for (const [env, ref] of Object.entries(m.secrets ?? {})) {
        let ok = false;
        if (d.deps) {
          try { (await d.deps.resolver.acquire({ [env]: ref })).release(); ok = true; } catch { ok = false; }
        }
        out.push({ env, ref, ok });
      }
      return out;
    },
  };
}
