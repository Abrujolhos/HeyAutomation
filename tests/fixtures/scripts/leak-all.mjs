// Recebe dois segredos por ambiente, prova que os recebeu (hash) e depois tenta deixá-los em todo o lado.
import { createHash } from 'node:crypto';
const sha = (s) => createHash('sha256').update(s ?? '').digest('hex').slice(0, 16);
const a = process.env.API_TOKEN;
const b = process.env.CERT_PEM;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.log(`received api=${sha(a)} cert=${sha(b)} mode=${process.env.HEYAUTO_MODE}`);
console.log(`plain ${a}`);
console.log(`cert ${b}`);
console.log(`json ${JSON.stringify({ a, b })}`);
console.log(`url https://x/?k=${encodeURIComponent(a)}&c=${encodeURIComponent(b)}`);
process.stdout.write(a.slice(0, 7));
await sleep(100);
process.stdout.write(a.slice(7) + '\n');
console.log('::heyauto::' + JSON.stringify({ type: 'summary', text: `used ${a}` }));
console.log('::heyauto::' + JSON.stringify({ type: 'progress', pct: 50, message: `with ${b.split('\n')[1]}` }));
console.log('::heyauto::' + JSON.stringify({ type: 'output', kind: 'link', title: 'x', url: `https://x/?k=${a}` }));
console.error(`fatal: rejected ${a}`);
process.exit(3);
