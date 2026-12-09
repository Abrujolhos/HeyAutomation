import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError } from './api';

export const POLL_MS = 5000;

export interface PollState<T> {
  data: T | undefined;
  error: ApiRequestError | undefined;
  loading: boolean;
  reload: () => Promise<void>;
}

/** Vai buscar `fn` já e de 5 em 5 s. Mantém os dados antigos se um pedido falhar; não sobrepõe pedidos; pára com o separador escondido. */
export function usePoll<T>(fn: () => Promise<T>, intervalMs = POLL_MS, deps: readonly unknown[] = []): PollState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiRequestError | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const busy = useRef(false);
  const alive = useRef(true);

  const reload = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const next = await fnRef.current();
      if (!alive.current) return;
      setData(next);
      setError(undefined);
    } catch (e) {
      if (alive.current) setError(e instanceof ApiRequestError ? e : new ApiRequestError(0, 'error', String(e)));
    } finally {
      busy.current = false;
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void reload();
    const t = setInterval(() => { if (!document.hidden) void reload(); }, intervalMs);
    const onVisible = () => { if (!document.hidden) void reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive.current = false; clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, intervalMs, ...deps]);

  return { data, error, loading, reload };
}
