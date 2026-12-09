// detached: sem isto o job object do libuv mata o neto com o pai e o teste passaria sem taskkill /T.
// Lança um neto de longa duração e escreve o pid dele no ficheiro dado em argv[2].
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, detached: true });
writeFileSync(process.argv[2], String(grandchild.pid));
console.log('child ready');
setInterval(() => {}, 1000);
