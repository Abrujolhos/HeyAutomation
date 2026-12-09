/**
 * Executa `task` sem sobreposição. Um pedido feito com `final = true` enquanto outro está em curso
 * não se perde: fica `pendingFinal` e corre logo a seguir (uma só vez, mesmo com vários pedidos).
 * Pedidos normais durante um em curso são descartados (o polling volta a tentar).
 */
export function createSerialRunner(task: () => Promise<void>): (final?: boolean) => Promise<void> {
  let busy = false;
  let pendingFinal = false;
  const run = async (final = false): Promise<void> => {
    if (busy) {
      if (final) pendingFinal = true;
      return;
    }
    busy = true;
    try {
      await task();
    } finally {
      busy = false;
    }
    if (pendingFinal) {
      pendingFinal = false;
      await run(false);
    }
  };
  return run;
}
