/**
 * Ambiente mínimo para lançar o Windows PowerShell 5.1 (`powershell.exe`) a partir do serviço.
 * Só passa o que o PowerShell precisa para arrancar. Em particular NUNCA passa `PSModulePath`: quando o processo pai
 * é o PowerShell 7 (ex.: Windows Terminal), o `PSModulePath` dele aponta para módulos do 7 e o 5.1 deixa de conseguir
 * carregar `Microsoft.PowerShell.Security` (`Get-Acl` falha); sem a variável o 5.1 usa os seus caminhos por omissão.
 */
const PS_ENV_KEYS = ['SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME'];

import path from 'node:path';

/** Windows PowerShell 5.1 pelo caminho absoluto de System32 (nunca pelo PATH). */
export const POWERSHELL_PATH = path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export function psEnv(source: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const want of PS_ENV_KEYS) {
    const k = Object.keys(source).find((x) => x.toLowerCase() === want.toLowerCase());
    if (k !== undefined && source[k] !== undefined) env[want] = source[k];
  }
  return { ...env, ...extra };
}
