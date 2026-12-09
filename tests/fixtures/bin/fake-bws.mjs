// Falso `bws` para testes: o comportamento escolhe-se pelo UUID. Nunca é o binário real.
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const [a, b, id, c, d] = args;
const ok = a === 'secret' && b === 'get' && c === '--output' && d === 'json' && args.length === 5;
if (!ok) { console.error('bad args: ' + JSON.stringify(args)); process.exit(64); }
const tail = id.slice(-4);
const token = process.env.BWS_ACCESS_TOKEN ?? '';
const out = (value) => console.log(JSON.stringify({ object: 'secret', id, key: 'k', value, note: '' }));
switch (tail) {
  case '0001': out(`value-for-${token}`); break;           // devolve o token para provar que chegou
  case '0002': setInterval(() => {}, 1000); if (process.env.FAKE_BWS_PIDFILE) writeFileSync(process.env.FAKE_BWS_PIDFILE, String(process.pid)); break; // pendura-se
  case '0003': console.error('Error: secret leak canary ' + token); process.exit(1); break;
  case '0004': console.log('{not json'); break;
  case '0005': console.log(JSON.stringify({ id, key: 'k' })); break; // sem value
  case '0006': out(JSON.stringify({ keys: Object.keys(process.env).sort(), config: process.env.BWS_CONFIG_FILE ?? null, cwd: process.cwd() })); break;
  case '0007': out(''); break;
  case '0008': out('multi\nline\nvalue-xyz'); break;
  default: console.error('not found'); process.exit(2);
}
