const HOUR_MS = 3_600_000;

/**
 * Início da janela de dados (`{{since}}`): fim do último sucesso, nunca mais antigo que o teto.
 * Sem sucesso e sem teto devolve null (sem limite). Sem sucesso e com teto devolve agora - teto.
 */
export function computeSince(a: { lastSuccessAt: Date | null; maxWindowHours: number | null; now: Date }): Date | null {
  const floor = a.maxWindowHours === null ? null : new Date(a.now.getTime() - a.maxWindowHours * HOUR_MS);
  if (!a.lastSuccessAt) return floor;
  if (!floor) return a.lastSuccessAt;
  return a.lastSuccessAt.getTime() < floor.getTime() ? floor : a.lastSuccessAt;
}
