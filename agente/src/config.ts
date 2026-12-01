/**
 * Configuracao do agente A2A lida do ambiente.
 */

export const PORTA_PADRAO = 7300;
export const MCP_URL_PADRAO = 'http://localhost:7301/mcp';

export interface ConfigAgente {
  readonly porta: number;
  readonly mcpUrl: URL;
  /** Endpoint A2A publico anunciado no Agent Card (`supportedInterfaces[].url`). */
  readonly urlPublica: URL;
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

/** AGENTE_URL_PUBLICA; padrao `http://localhost:<porta>/a2a`. */
export function lerUrlPublica(valor: string | undefined, porta: number): URL {
  const texto = valor === undefined || valor.trim() === '' ? `http://localhost:${porta}/a2a` : valor.trim();
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    throw new ErroConfiguracao('AGENTE_URL_PUBLICA invalida: esperado URL http(s) absoluta');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ErroConfiguracao('AGENTE_URL_PUBLICA invalida: esperado URL http(s) absoluta');
  }
  return url;
}

export function carregarConfig(env: Ambiente = process.env): ConfigAgente {
  const porta = lerPorta(env['AGENTE_PORT'], 'AGENTE_PORT', PORTA_PADRAO);
  return {
    porta,
    mcpUrl: lerMcpUrl(env['MCP_URL']),
    urlPublica: lerUrlPublica(env['AGENTE_URL_PUBLICA'], porta),
  };
}
