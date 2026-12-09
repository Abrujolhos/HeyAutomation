/**
 * Um fornecedor de segredos. `ref` é a parte do identificador depois do prefixo
 * (`wincred:nome` -> `nome`; `bws:<uuid>` -> `<uuid>`). Devolve o valor ou lança; nunca devolve vazio.
 */
export interface SecretProvider {
  name: string;
  get(ref: string, signal: AbortSignal): Promise<string>;
}

/** Erro de um fornecedor. A mensagem nunca contém o valor nem a saída do processo auxiliar. */
export class SecretError extends Error {
  constructor(message: string, public readonly code: 'not_found' | 'invalid' | 'unsupported' | 'provider_error' | 'timeout' = 'provider_error') {
    super(message);
    this.name = 'SecretError';
  }
}
