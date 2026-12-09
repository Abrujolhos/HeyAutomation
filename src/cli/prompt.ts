import { createInterface } from 'node:readline';

export type Ask = (question: string) => Promise<string>;

/**
 * Lê uma palavra-passe sem eco. Num terminal usa o modo "raw" (nada é escrito); com stdin redirecionado
 * (scripts, testes) lê uma linha por pergunta.
 */
export function createHiddenAsk(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stderr): { ask: Ask; close(): void } {
  if (!input.isTTY) {
    const it = createInterface({ input, terminal: false })[Symbol.asyncIterator]();
    return {
      ask: async (q) => {
        output.write(q);
        const next = await it.next();
        output.write('\n');
        return next.done ? '' : next.value;
      },
      close: () => { void it.return?.(); },
    };
  }
  const ask: Ask = (question) => new Promise((resolve, reject) => {
    output.write(question);
    let buf = '';
    const finish = (err?: Error): void => {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      if (err) reject(err); else resolve(buf);
    };
    const onData = (chunk: Buffer | string): void => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else if (ch >= ' ') buf += ch;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
  return { ask, close: () => undefined };
}
