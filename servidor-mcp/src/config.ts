/**
 * Configuracao do servidor-mcp lida do ambiente.
 *
 * O valor de REQUEST_STATE_SECRET nunca aparece em mensagens de erro ou logs.
 */

export const PORTA_PADRAO = 7301;
export const MIN_BYTES_SEGREDO = 32;

export interface ConfigServidorMcp {
  readonly porta: number;
  /** Chave bruta (bytes) para proteger o requestState. */
  readonly requestStateSecret: Uint8Array;
}

export class ErroConfiguracao extends Error {
  override readonly name = 'ErroConfiguracao';
}

type Ambiente = Readonly<Record<string, string | undefined>>;

export function lerPorta(valor: string | undefined, nome: string, padrao: number): number {
  if (valor === undefined || valor.trim() === '') return padrao;
  const texto = valor.trim();
  if (!/^\d+$/.test(texto)) {
    throw new ErroConfiguracao(`${nome} invalida: esperado inteiro entre 1 e 65535`);
  }
  const porta = Number(texto);
  if (porta < 1 || porta > 65535) {
    throw new ErroConfiguracao(`${nome} invalida: esperado inteiro entre 1 e 65535`);
  }
  return porta;
}

export function lerSegredo(valor: string | undefined): Uint8Array {
  const texto = valor?.trim() ?? '';
  if (texto === '') {
    throw new ErroConfiguracao(
      'REQUEST_STATE_SECRET ausente: defina uma chave hex com pelo menos 32 bytes ' +
        '(gere com: python3 -c "import secrets; print(secrets.token_hex(32))")',
    );
  }
  if (!/^[0-9a-fA-F]+$/.test(texto) || texto.length % 2 !== 0) {
    throw new ErroConfiguracao('REQUEST_STATE_SECRET invalido: deve ser hexadecimal com numero par de digitos');
  }
  const bytes = Buffer.from(texto, 'hex');
  if (bytes.length < MIN_BYTES_SEGREDO) {
    throw new ErroConfiguracao(
      `REQUEST_STATE_SECRET curto demais: minimo ${MIN_BYTES_SEGREDO} bytes (${MIN_BYTES_SEGREDO * 2} digitos hex), recebido ${bytes.length} bytes`,
    );
  }
  return new Uint8Array(bytes);
}

export function carregarConfig(env: Ambiente = process.env): ConfigServidorMcp {
  const porta = lerPorta(env['MCP_PORT'], 'MCP_PORT', PORTA_PADRAO);
  const segredo = lerSegredo(env['REQUEST_STATE_SECRET']);
  // Nao enumeravel: console.log(config), JSON.stringify(config) e spreads nao expoem a chave.
  return Object.defineProperty({ porta }, 'requestStateSecret', {
    value: segredo,
    enumerable: false,
  }) as ConfigServidorMcp;
}
