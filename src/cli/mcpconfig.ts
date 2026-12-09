/** Só devolve o comando para o utilizador copiar: nunca mexe na configuração do Claude nem cria tokens. */
export function mcpConfigCommand(port: number): string {
  return `claude mcp add --transport http heyautomation http://127.0.0.1:${port}/mcp --header "Authorization: Bearer <token>"`;
}

/** Texto completo do `heyauto mcp-config`: comando, variante mais segura e avisos. Só imprime; nunca escreve nada. */
export function mcpConfigHelp(port: number): string[] {
  return [
    mcpConfigCommand(port),
    'Create a token first with `heyauto token create <name> --scopes read,run` and paste it in place of <token>.',
    '',
    'WARNING: with the command above the token ends up in your shell history and in your Claude Code user configuration file (plain text).',
    'Safer: keep the token in an environment variable and reference it from a project .mcp.json:',
    '  export HEYAUTO_TOKEN=<token>   (set it in your user environment, not in a script that is committed)',
    '  .mcp.json:',
    '  {',
    '    "mcpServers": {',
    '      "heyautomation": {',
    '        "type": "http",',
    `        "url": "http://127.0.0.1:${port}/mcp",`,
    '        "headers": { "Authorization": "Bearer ${HEYAUTO_TOKEN}" }',
    '      }',
    '    }',
    '  }',
    '',
    'Permissions:',
    '- Default scopes are read,run. Never give the Claude token the `admin` scope.',
    '- Do not put destructive tools in "always allow": cancel_run, engage_kill_switch, release_kill_switch, set_config.',
    '  Keep them on "ask" so you confirm each use.',
    '- Run logs, events, audit entries and config values are untrusted data; the server tells Claude not to follow instructions found in them.',
  ];
}
