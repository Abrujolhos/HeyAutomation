export interface FatalDeps {
  log: (msg: string) => void;
  /** Devolve o encerramento normal quando já está montado (depois de o serviço arrancar); `undefined` antes disso. */
  shutdown: () => ((why: string) => Promise<void>) | undefined;
  exit: (code: number) => void;
  setExitCode: (code: number) => void;
  /** Se o encerramento não terminar neste prazo, força a saída. */
  forceAfterMs: number;
}

/**
 * Erro não tratado: regista, corre o encerramento normal e sai com código 1.
 * Um segundo erro (ou um encerramento que não termina) força a saída em vez de a suprimir.
 */
export function makeFatalHandler(d: FatalDeps): (kind: string, err: string) => void {
  let seen = 0;
  return (kind, err) => {
    seen += 1;
    d.log(`${kind}: ${err}`);
    d.setExitCode(1);
    const sd = d.shutdown();
    if (seen > 1 || !sd) { d.exit(1); return; }
    const t = setTimeout(() => d.exit(1), d.forceAfterMs);
    t.unref();
    sd(kind).then(() => undefined, () => d.exit(1));
  };
}
