#!/usr/bin/env node
import { join } from 'node:path';
import { loadConfig, workspaceRoot } from './config.js';
import { ensureWorkspaceGuard } from './workspace.js';
import { migrate, openDb } from './db/db.js';
import { createHiddenAsk } from './cli/prompt.js';
import { runInit, type CliIo } from './cli/init.js';
import { runToken } from './cli/token.js';
import { mcpConfigHelp } from './cli/mcpconfig.js';
import { defaultTemplatesDir, workspaceInit } from './cli/workspace.js';
import { runNew } from './cli/new.js';
import { runValidate } from './cli/validate.js';
import { readStdinValue, runSecret } from './cli/secret.js';
import { createSecretsRuntime } from './secrets/index.js';
import { createSecretsService } from './services/secrets.js';
import { createAudit } from './services/audit.js';
import { loadManifests } from './manifest/loader.js';

const USAGE = `heyauto <command>
  init [--user admin] [--reset]      create the local user (password asked without echo)
  token create <name> [--scopes read,run]
  token list
  token revoke <id>
  new <id> [--sends-external]        create an automation folder from the _template
  validate [id]                      check manifests and mechanical rules (exit 1 on problems)
  workspace init                     seed the automations folder (never overwrites; local git, no remote)
  secret set|list|rm|check|config    local secrets vault (the value is read from stdin or a hidden prompt, never from arguments)
  mcp-config                         print the "claude mcp add" command (placeholder token; changes nothing)`;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const io: CliIo = { out: (l) => console.log(l), err: (l) => console.error(l) };
  if (cmd === 'mcp-config') {
    for (const line of mcpConfigHelp(loadConfig().port)) io.out(line);
    return 0;
  }
  if (cmd === 'new') return runNew(loadConfig().automationsDir, defaultTemplatesDir(), rest, io);
  if (cmd === 'validate') return runValidate(loadConfig().automationsDir, rest, io);
  if (cmd === 'workspace') {
    if (rest.length === 1 && rest[0] === 'init') return workspaceInit(loadConfig().automationsDir, defaultTemplatesDir(), io);
    io.err('usage: heyauto workspace init');
    return 2;
  }
  if (cmd === 'secret') {
    const config = loadConfig();
    const db = openDb(join(config.dataDir, 'db.sqlite'));
    try {
      migrate(db);
      const rt = createSecretsRuntime({ dataDir: config.dataDir, db });
      const audit = createAudit(db, () => new Date());
      const service = createSecretsService({
        deps: { vault: rt.vault, resolver: rt.resolver },
        manifests: () => loadManifests(config.automationsDir).manifests,
        audit: audit.write,
      });
      const readValue = async (): Promise<string> => {
        if (!process.stdin.isTTY) return readStdinValue(process.stdin);
        const reader = createHiddenAsk();
        try {
          const a = await reader.ask('Value (hidden): ');
          const b = await reader.ask('Repeat: ');
          if (a !== b) throw new Error('values do not match');
          return a;
        } finally { reader.close(); }
      };
      return await runSecret(rest, {
        service, readValue,
        settings: {
          get: (k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value,
          set: (k, v) => { db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v); audit.write('cli', 'secret.config', k); },
        },
      }, io);
    } finally {
      db.close();
    }
  }
  if (cmd !== 'init' && cmd !== 'token') {
    io.err(USAGE);
    return cmd === undefined || cmd === '--help' || cmd === 'help' ? 0 : 2;
  }
  if (cmd === 'init') for (const w of ensureWorkspaceGuard(workspaceRoot()).warnings) io.err(`warning: ${w}`);
  const db = openDb(join(loadConfig().dataDir, 'db.sqlite'));
  try {
    migrate(db);
    if (cmd === 'init') {
      const reader = createHiddenAsk();
      try { return await runInit(db, rest, reader.ask, io, { port: loadConfig().port }); } finally { reader.close(); }
    }
    return await runToken(db, rest, io);
  } finally {
    db.close();
  }
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: unknown) => {
  console.error(`heyauto: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
