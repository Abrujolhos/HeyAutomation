import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CliIo } from './init.js';

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const YAML_WORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off']);
const TEXT = /\.(yaml|mjs|md)$/;

function displayName(id: string): string {
  const s = id.replace(/-/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function render(text: string, vars: Record<string, string>): string {
  return text.replace(/__[A-Z_]+__/g, (t) => vars[t] ?? t);
}

function copyTree(from: string, to: string, vars: Record<string, string>): void {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory()) copyTree(src, dst, vars);
    else if (e.isFile()) {
      if (TEXT.test(e.name)) writeFileSync(dst, render(readFileSync(src, 'utf8'), vars));
      else copyFileSync(src, dst);
    }
  }
}

/** `heyauto new <id> [--sends-external]`: cria `<automationsDir>/<id>` a partir do `_template`. */
export function runNew(automationsDir: string, templatesDir: string, args: string[], io: CliIo): number {
  let id: string | undefined;
  let sendsExternal = false;
  for (const a of args) {
    if (a === '--sends-external') sendsExternal = true;
    else if (a.startsWith('-')) { io.err(`unknown argument: ${a}`); return 2; }
    else if (id === undefined) id = a;
    else { io.err(`unexpected argument: ${a}`); return 2; }
  }
  if (id === undefined) { io.err('usage: heyauto new <id> [--sends-external]'); return 2; }
  if (!ID.test(id) || YAML_WORDS.has(id)) {
    io.err(`invalid id '${id}': use kebab-case, starting with a letter (a-z, 0-9, hyphens)`);
    return 2;
  }
  const dest = path.join(automationsDir, id);
  if (existsSync(dest)) { io.err(`'${id}' already exists in ${automationsDir}`); return 1; }
  const tpl = path.join(templatesDir, '_template');
  if (!existsSync(tpl)) {
    io.err(`_template not found in ${templatesDir}; run 'heyauto workspace init' first`);
    return 1;
  }
  copyTree(tpl, dest, { __ID__: id, __NAME__: displayName(id), __SENDS_EXTERNAL__: String(sendsExternal) });
  io.out(`Created ${dest}`);
  io.out(`Next: write run.mjs and README.md, then 'npm run heyauto -- validate ${id}'. No schedule is set; do not enable one or a real send until the user approves.`);
  return 0;
}
