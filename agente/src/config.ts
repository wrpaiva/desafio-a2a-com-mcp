/**
 * Configuracao do agente A2A lida do ambiente.
 */

export const PORTA_PADRAO = 7300;
export const MCP_URL_PADRAO = 'http://localhost:7301/mcp';

export interface ConfigAgente {
  readonly porta: number;
  readonly mcpUrl: URL;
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

export function lerMcpUrl(valor: string | undefined): URL {
  const texto = valor === undefined || valor.trim() === '' ? MCP_URL_PADRAO : valor.trim();
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    throw new ErroConfiguracao('MCP_URL invalida: esperado URL http(s) absoluta');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ErroConfiguracao('MCP_URL invalida: esperado URL http(s) absoluta');
  }
  return url;
}

export function carregarConfig(env: Ambiente = process.env): ConfigAgente {
  return {
    porta: lerPorta(env['AGENTE_PORT'], 'AGENTE_PORT', PORTA_PADRAO),
    mcpUrl: lerMcpUrl(env['MCP_URL']),
  };
}
