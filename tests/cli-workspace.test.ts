import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { workspaceInit } from '../src/cli/workspace.js';
import { runNew } from '../src/cli/new.js';
import { runValidate } from '../src/cli/validate.js';

const TEMPLATES = path.resolve(import.meta.dirname, '..', 'templates', 'automations');
let tmp: string;
let out: string[];
let err: string[];
const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };

// validate usa a mesma guarda de ACL do serviço; as pastas temporárias dos testes não são seguras por definição
beforeEach(() => { vi.stubEnv('HEYAUTO_ALLOW_INSECURE_ACL', '1'); tmp = mkdtempSync(path.join(tmpdir(), 'heyauto-ws-')); out = []; err = []; });
afterEach(() => { vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); });

describe('workspace init', () => {
  it('seeds RULES.md, _template and examples into an empty dir, runs git init, and is idempotent without overwriting existing files', () => {
    const dir = path.join(tmp, 'automations');
    expect(workspaceInit(dir, TEMPLATES, io)).toBe(0);
    for (const f of ['README.md', 'RULES.md', '.gitignore', '_template/automation.yaml', '_template/run.mjs',
      'hello-heartbeat/automation.yaml', 'hello-heartbeat/run.mjs', 'failure-demo/automation.yaml', 'failure-demo/run.mjs']) {
      expect(existsSync(path.join(dir, f)), f).toBe(true);
    }
    expect(existsSync(path.join(dir, '.git'))).toBe(true);
    expect(readFileSync(path.join(dir, '.gitignore'), 'utf8')).toContain('.env');

    const rules = path.join(dir, 'RULES.md');
    writeFileSync(rules, 'my own edit');
    writeFileSync(path.join(dir, '.gitignore'), 'custom\n');
    out.length = 0;
    expect(workspaceInit(dir, TEMPLATES, io)).toBe(0);
    expect(readFileSync(rules, 'utf8')).toBe('my own edit');
    expect(readFileSync(path.join(dir, '.gitignore'), 'utf8')).toBe('custom\n');
    expect(out.join('\n')).toContain('kept');
  });

  it('keeps an existing git repo and gives it no remote', () => {
    const dir = path.join(tmp, 'automations');
    mkdirSync(dir);
    expect(workspaceInit(dir, TEMPLATES, io)).toBe(0);
    const cfg = readFileSync(path.join(dir, '.git', 'config'), 'utf8');
    expect(cfg).not.toContain('[remote');
    const head = readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8');
    expect(workspaceInit(dir, TEMPLATES, io)).toBe(0);
    expect(readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8')).toBe(head);
  });
});

describe('new', () => {
  it('creates a valid folder from the template', () => {
    const dir = path.join(tmp, 'automations');
    workspaceInit(dir, TEMPLATES, io);
    expect(runNew(dir, TEMPLATES, ['relatorio-semanal'], io)).toBe(0);
    const yaml = readFileSync(path.join(dir, 'relatorio-semanal', 'automation.yaml'), 'utf8');
    expect(yaml).toContain('id: relatorio-semanal');
    expect(yaml).not.toContain('__ID__');
    expect(existsSync(path.join(dir, 'relatorio-semanal', 'run.mjs'))).toBe(true);
    expect(existsSync(path.join(dir, 'relatorio-semanal', 'README.md'))).toBe(true);
    err.length = 0;
    expect(runValidate(dir, ['relatorio-semanal'], io)).toBe(0);
    expect(err).toEqual([]);
  });

  it('--sends-external sets the flag and stays draft_only', () => {
    const dir = path.join(tmp, 'automations');
    workspaceInit(dir, TEMPLATES, io);
    expect(runNew(dir, TEMPLATES, ['envia-algo', '--sends-external'], io)).toBe(0);
    const yaml = readFileSync(path.join(dir, 'envia-algo', 'automation.yaml'), 'utf8');
    expect(yaml).toContain('sends_external: true');
    expect(yaml).toContain('mode: draft_only');
    expect(runValidate(dir, ['envia-algo'], io)).toBe(0);
  });

  it('rejects an id that already exists, and ids that are not kebab-case', () => {
    const dir = path.join(tmp, 'automations');
    workspaceInit(dir, TEMPLATES, io);
    expect(runNew(dir, TEMPLATES, ['hello-heartbeat'], io)).toBe(1);
    expect(err.join('\n')).toContain('already exists');
    expect(runNew(dir, TEMPLATES, ['Bad_Id'], io)).toBe(2);
    expect(runNew(dir, TEMPLATES, ['..'], io)).toBe(2);
    expect(runNew(dir, TEMPLATES, ['_hidden'], io)).toBe(2);
  });
});

describe('validate', () => {
  it('exits 1 and lists issues for a broken manifest', () => {
    const dir = path.join(tmp, 'automations');
    mkdirSync(path.join(dir, 'broken'), { recursive: true });
    writeFileSync(path.join(dir, 'broken', 'automation.yaml'), 'id: broken\nname: x\ndescription: d\ncommand: bash\nargs: [-c, ls]\ntimeout_sec: 5\n');
    expect(runValidate(dir, [], io)).toBe(1);
    const all = err.join('\n');
    expect(all).toContain('broken');
    expect(all).toContain('shell interpreters');
  });

  it('flags a folder without README.md and an unknown id argument', () => {
    const dir = path.join(tmp, 'automations');
    workspaceInit(dir, TEMPLATES, io);
    runNew(dir, TEMPLATES, ['sem-readme'], io);
    rmSync(path.join(dir, 'sem-readme', 'README.md'));
    expect(runValidate(dir, ['sem-readme'], io)).toBe(1);
    expect(err.join('\n')).toContain('README.md');
    expect(runValidate(dir, ['nao-existe'], io)).toBe(1);
  });

  it('exits 0 for the repo automations', () => {
    expect(runValidate(TEMPLATES, [], io)).toBe(0);
    expect(err).toEqual([]);
  });
});
