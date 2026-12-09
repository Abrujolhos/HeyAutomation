/** Valores mais curtos do que isto não se mascaram (falsos positivos em todo o lado). */
export const MIN_MASK_LEN = 6;
export const MASK = '***';

/**
 * Formas literais a esconder para os valores dados: o valor, com CRLF se for multi-linha, escapado em JSON,
 * codificado em URL, e cada linha longa de um valor multi-linha. Mais longas primeiro.
 */
export function maskPatterns(values: readonly string[]): string[] {
  const set = new Set<string>();
  for (const v of values) {
    if (v.length < MIN_MASK_LEN) continue;
    set.add(v);
    if (v.includes('\n')) {
      set.add(v.replace(/\r?\n/g, '\r\n'));
      for (const line of v.split(/\r?\n/)) if (line.length >= MIN_MASK_LEN) set.add(line);
    }
    const j = JSON.stringify(v).slice(1, -1);
    if (j !== v && j.length >= MIN_MASK_LEN) set.add(j);
    const u = encodeURIComponent(v);
    if (u !== v) set.add(u);
  }
  return [...set].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const regexOf = (patterns: readonly string[]): RegExp | null => (patterns.length ? new RegExp(patterns.map(esc).join('|'), 'g') : null);

export function maskText(patterns: readonly string[], text: string): string {
  const re = regexOf(patterns);
  return re ? text.replace(re, MASK) : text;
}

/** Quantos caracteres do fim de `buf` podem ser o início de um padrão (a reter até chegar mais texto). */
function holdLength(patterns: readonly string[], buf: string): number {
  let hold = 0;
  for (const p of patterns) {
    const first = p.charAt(0);
    const from = Math.max(0, buf.length - (p.length - 1));
    for (let i = from; i < buf.length; i++) {
      if (buf.length - i <= hold) break;
      if (buf.charAt(i) === first && p.startsWith(buf.slice(i))) { hold = buf.length - i; break; }
    }
  }
  return hold;
}

/**
 * Máscara em fluxo: junta o que ficou retido do bloco anterior, substitui e retém o fim que ainda pode vir a ser o
 * começo de um segredo partido entre blocos. `end()` devolve o que sobrou.
 */
export function createStreamMasker(patterns: readonly string[]): { write(chunk: string): string; end(): string } {
  const re = regexOf(patterns);
  if (!re) return { write: (c) => c, end: () => '' };
  let held = '';
  return {
    write(chunk: string): string {
      const buf = (held + chunk).replace(re, MASK);
      const keep = holdLength(patterns, buf);
      held = buf.slice(buf.length - keep);
      return buf.slice(0, buf.length - keep);
    },
    end(): string {
      const out = held;
      held = '';
      return out;
    },
  };
}
