export interface ArgVars {
  since: string;
  mode: string;
  run_id: string;
  config: Record<string, unknown>;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = new RegExp('[\u0000-\u001f\u007f-\u009f\u2028\u2029]');

function configValue(config: Record<string, unknown>, keyPath: string, token: string): string {
  let cur: unknown = config;
  for (const part of keyPath.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, part)) {
      throw new Error(`unknown placeholder {{${token}}}: config key '${keyPath}' is not set`);
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  if (cur === null || cur === undefined) return '';
  return typeof cur === 'object' ? JSON.stringify(cur) : String(cur);
}

/**
 * Substitui {{since}} {{mode}} {{run_id}} {{config.chave}} dentro de cada elemento.
 * Cada elemento continua a ser um único argumento (nunca é partido nem passa por um shell).
 * Valores de `config.*` são dados do utilizador, por isso não podem injetar opções:
 *  - caracteres de controlo (\r \n \0 ...) são recusados ("unsafe argument");
 *  - se o argumento renderizado começa por um hífen (`-`, travessões Unicode), vindo do valor, é recusado;
 *  - se o argumento renderizado começa por `/` e o elemento escrito não começa por `/` (a barra veio do valor), é recusado
 *    (valores tipo caminho levam prefixo: `--p={{config.x}}`); uma barra escrita no próprio elemento (`/c={{config.x}}`) é aceite.
 *    Para aceitar valores com `-` à frente, escrever o elemento com prefixo: `--k={{config.x}}`.
 */
const DASH = /^[-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/;

export function renderArgs(args: string[], vars: ArgVars): string[] {
  return args.map((arg) => {
    let usedConfig = false;
    const rendered = arg.replace(PLACEHOLDER, (match, token: string) => {
      if (token === 'since' || token === 'mode' || token === 'run_id') return vars[token];
      if (token.startsWith('config.') && token.length > 'config.'.length) {
        const value = configValue(vars.config, token.slice('config.'.length), token);
        if (CONTROL_CHARS.test(value)) {
          throw new Error(`unsafe argument: {{${token}}} contains a control character (newline, NUL, ...)`);
        }
        usedConfig = true;
        return value;
      }
      throw new Error(`unknown placeholder {{${token}}}`);
    });
    // o primeiro caracter do argumento JÁ RENDERIZADO decide: um placeholder vazio à frente não esconde um `-` do valor
    if (usedConfig && DASH.test(rendered) && !DASH.test(arg)) {
      throw new Error(`unsafe argument: the value of a config placeholder in '${arg}' makes the argument start with a dash and would be read as an option; write the element as --name=${arg}`);
    }
    if (usedConfig && rendered.startsWith('/') && !arg.startsWith('/')) {
      throw new Error(`unsafe argument: ${arg} renders to an argument starting with '/' from a value (a switch for many Windows tools); write the element with a prefix, e.g. --path=${arg}`);
    }
    return rendered;
  });
}
