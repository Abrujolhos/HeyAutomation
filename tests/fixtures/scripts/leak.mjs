// Escreve o valor de LEAK de várias formas, para testar o mascaramento. Argumento: modo.
const v = process.env.LEAK ?? '';
const mode = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (mode === 'plain') console.log(`token=${v} ok`);
if (mode === 'split') {
  const h = Math.floor(v.length / 2);
  process.stdout.write(`pre ${v.slice(0, h)}`);
  await sleep(120);
  process.stdout.write(`${v.slice(h)} post\n`);
}
if (mode === 'split-multi') {
  // um valor multi-linha partido em três escritas
  const a = Math.floor(v.length / 3);
  process.stdout.write(v.slice(0, a));
  await sleep(80);
  process.stdout.write(v.slice(a, 2 * a));
  await sleep(80);
  process.stdout.write(v.slice(2 * a) + '\n');
}
if (mode === 'stderr') { console.error(`fatal: cannot use ${v}`); process.exitCode = 1; }
if (mode === 'event') console.log('::heyauto::' + JSON.stringify({ type: 'summary', text: `done with ${v}` }));
if (mode === 'event-output') console.log('::heyauto::' + JSON.stringify({ type: 'output', kind: 'link', title: `t ${v}`, url: `https://x/?k=${encodeURIComponent(v)}` }));
if (mode === 'tail') process.stdout.write(`end ${v}`);
if (mode === 'prefix-tail') process.stdout.write(`end ${v.slice(0, 4)}`);
