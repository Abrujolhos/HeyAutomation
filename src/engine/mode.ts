import type { Manifest } from '../manifest/schema.js';

export const PLAN_A_DRAFT_REASON = 'Envio externo: em rascunho até haver aprovação (plano B); o manifesto não pode passar a modo real.';

/**
 * Única decisão do modo de uma execução (HEYAUTO_MODE).
 * Plano A não tem caminho de aprovação, por isso uma automação com `sends_external: true` corre SEMPRE em
 * `draft`, seja qual for o `mode`/`auto_confirmed` do manifesto: editar um ficheiro não pode ligar envios reais.
 * As aprovações do plano B levantam esta restrição aqui, e só aqui.
 */
export function effectiveMode(m: Pick<Manifest, 'sends_external'>): { mode: 'draft' | 'live'; reason: string | null } {
  if (m.sends_external) return { mode: 'draft', reason: PLAN_A_DRAFT_REASON };
  return { mode: 'live', reason: null };
}
