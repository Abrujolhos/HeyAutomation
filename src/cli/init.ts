import { loadConfig, workspaceRoot } from '../config.js';
import type { Db } from '../db/db.js';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, createUser, userExists } from '../api/auth.js';
import { currentUserSid, icaclsCommand } from '../security/acl.js';
import type { Ask } from './prompt.js';

export interface CliIo { out: (line: string) => void; err: (line: string) => void }

/** `heyauto init [--user admin] [--reset]`: cria o utilizador local (a palavra-passe é pedida sem eco). */
export async function runInit(db: Db, args: string[], ask: Ask, io: CliIo, opts: { port: number } = { port: loadConfig().port }): Promise<number> {
  let user = 'admin';
  let reset = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--reset') reset = true;
    else if (a === '--user') {
      user = args[++i] ?? '';
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(user)) { io.err('invalid --user'); return 2; }
    } else { io.err(`unknown argument: ${a}`); return 2; }
  }
  if (userExists(db, user) && !reset) {
    io.err(`user '${user}' already exists; use --reset to change the password (this ends all sessions)`);
    return 1;
  }
  const password = await ask('New password: ');
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    io.err(`password must have between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`);
    return 1;
  }
  if ((await ask('Repeat password: ')) !== password) { io.err('passwords do not match'); return 1; }
  await createUser(db, user, password);
  io.out(`User '${user}' ready. Start the service and log in at http://127.0.0.1:${opts.port}/.`);
  io.out('Required (not run for you): otherwise other local users can modify the database and the automations, and the service refuses to start. Works in PowerShell and cmd; run once in an elevated prompt:');
  io.out('  ' + icaclsCommand(workspaceRoot(), currentUserSid() ?? `${process.env.USERDOMAIN ?? ''}\\${process.env.USERNAME ?? ''}`));
  io.out('Or use scripts\\harden-acl.ps1 (prints the same commands; -Apply runs them).');
  return 0;
}
