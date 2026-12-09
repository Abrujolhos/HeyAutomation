import { parseSecretRef } from './refs.js';
import type { SecretProvider } from './types.js';

/** Não se resolveu um segredo: a execução falha fechada. A mensagem só tem o nome da variável (sem ref nem valor). */
export class SecretUnavailableError extends Error {
  constructor(public readonly env: string) {
    super(`secret_unavailable:${env}`);
    this.name = 'SecretUnavailableError';
  }
}

export interface SecretLease {
  /** ENV_NAME -> valor. Só vive na memória, durante a execução. */
  values: Record<string, string>;
  /** Idempotente. Quando o último detentor liberta, a entrada sai da cache. */
  release(): void;
}

export interface SecretResolver {
  acquire(refs: Record<string, string>, signal?: AbortSignal): Promise<SecretLease>;
  /** Só para testes e diagnóstico. */
  cacheSize(): number;
}

export interface ResolverOptions {
  providers: Record<string, SecretProvider>;
  /** Validade de uma entrada em cache (por omissão 60 s). */
  ttlMs?: number;
  /** Teto para resolver todos os segredos de uma execução (por omissão 20 s). */
  timeoutMs?: number;
  now?: () => number;
}

interface Entry { ref: string; value: string; expires: number; holders: number }

function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e: unknown) => { signal.removeEventListener('abort', onAbort); reject(e instanceof Error ? e : new Error('provider error')); },
    );
  });
}

export function createSecretResolver(o: ResolverOptions): SecretResolver {
  const ttl = o.ttlMs ?? 60_000;
  const timeout = o.timeoutMs ?? 20_000;
  const now = o.now ?? Date.now;
  const cache = new Map<string, Entry>();
  const inflight = new Map<string, Promise<string>>();

  const fetchOne = (ref: string, signal: AbortSignal): Promise<string> => {
    const parsed = parseSecretRef(ref);
    const provider = parsed ? o.providers[parsed.provider] : undefined;
    if (!parsed || !provider) return Promise.reject(new Error('unresolvable'));
    return provider.get(parsed.id, signal).then((v) => {
      if (typeof v !== 'string' || v === '') throw new Error('empty');
      return v;
    });
  };

  return {
    cacheSize: () => cache.size,
    async acquire(refs, signal) {
      const sig = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
      const held: Entry[] = [];
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        for (const e of held) {
          if (--e.holders <= 0 && cache.get(e.ref) === e) cache.delete(e.ref);
        }
      };
      const values: Record<string, string> = {};
      try {
        await Promise.all(Object.entries(refs).map(async ([env, ref]) => {
          try {
            let e = cache.get(ref);
            if (e && e.expires <= now()) { cache.delete(ref); e = undefined; }
            if (!e) {
              let p = inflight.get(ref);
              if (!p) {
                // o pedido partilhado tem o seu próprio tempo limite: não depende do sinal de quem pediu primeiro
                const shared = AbortSignal.timeout(timeout);
                p = fetchOne(ref, shared).finally(() => inflight.delete(ref));
                p.catch(() => undefined);
                inflight.set(ref, p);
              }
              // cada chamador só embrulha a espera com o seu próprio sinal
              const value = await abortable(p, sig);
              // falha parcial: o acquire já falhou e libertou; não guardar nem contar nada
              if (released) return;
              e = cache.get(ref);
              if (!e) { e = { ref, value, expires: now() + ttl, holders: 0 }; cache.set(ref, e); }
            }
            if (released) return;
            e.holders++;
            held.push(e);
            values[env] = e.value;
          } catch {
            throw new SecretUnavailableError(env);
          }
        }));
      } catch (err) {
        release();
        throw err;
      }
      return { values, release };
    },
  };
}
