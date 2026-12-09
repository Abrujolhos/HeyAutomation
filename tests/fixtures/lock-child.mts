import { acquireSingleton } from '../../src/singleton.js';
const [dir, at] = process.argv.slice(2);
while (Date.now() < Number(at)) { /* alinha os arranques */ }
try {
  await acquireSingleton(dir!);
  console.log('ACQ');
  setInterval(() => undefined, 1000); // mantém o processo (e a exclusão) vivo
} catch {
  console.log('REF');
  setTimeout(() => process.exit(0), 50);
}
