const out = (o) => console.log('::heyauto::' + JSON.stringify(o));
out({ type: 'progress', pct: 50, message: 'metade' });
console.log('::heyauto::{not json');
console.log('::heyauto::{"type":"desconhecido"}');
out({ type: 'output', kind: 'file', path: 'C:/x/a.pdf', title: 'Invoice' });
out({ type: 'summary', text: 'feito' });
