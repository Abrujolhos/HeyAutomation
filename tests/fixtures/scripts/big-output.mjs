const line = 'x'.repeat(99) + '\n';
for (let i = 0; i < 2000; i++) process.stdout.write(line);
process.stdout.write('y'.repeat(50000) + '\n');
// segmento > 200 KB sem quebra de linha: exercita o corte por MAX_PENDING_CHARS
process.stdout.write('z'.repeat(200 * 1024 + 7));
