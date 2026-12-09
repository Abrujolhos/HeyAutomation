// failure-demo: falha sempre, com uma mensagem clara em stderr e código de saída 1.
console.log(`::heyauto::${JSON.stringify({ type: 'progress', pct: 10, message: 'A preparar a falha de demonstração' })}`);
console.error('failure-demo: falha de demonstração. Esta automação falha sempre, de propósito, para mostrar o fluxo de falha.');
process.exit(1);
