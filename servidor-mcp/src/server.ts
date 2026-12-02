/**
 * Fabrica do servidor MCP (stateless): um McpServer novo por request HTTP.
 * O ServicoSalas (estado de dominio, reservas em memoria) e injetado e vive fora
 * da fabrica, como singleton do processo.
 *
 * Validacao de _meta, headers espelhados, capabilities, tool/resource desconhecido
 * e requestState adulterado/expirado ficam a cargo do SDK (ver README, "Decisoes tecnicas").
 */
import { createMcpHandler, McpServer, type McpHttpHandler } from '@modelcontextprotocol/server';
import type { ServicoSalas } from './domain/contrato.js';
import { escreverNoStderr, textoSeguroParaLog, type Escritor } from './protocol/log.js';
import type { CodecRequestState } from './protocol/request-state.js';
import { registrarPolitica } from './resources/politica.js';
import { registrarTools } from './tools/index.js';

export const INFO_SERVIDOR = { name: 'central-de-salas', version: '1.0.0' } as const;

export interface DependenciasServidor {
  readonly servico: ServicoSalas;
  /** Codec do requestState (MRTR). O SDK verifica o estado antes do handler; falha => -32602. */
  readonly codec: CodecRequestState;
  /** Destino de erros internos do SDK (motivo real de rejeicoes). Padrao: stderr. */
  readonly onerror?: (erro: Error) => void;
}

// onerror padrao (exportado para teste). A mensagem do SDK pode citar valores do cliente
// (o -32020 repete o `method` do corpo): sem a limpeza, um `\n` ali forjaria uma linha
// `[mcp] ...` inteira. Ver textoSeguroParaLog em protocol/log.ts.
export const erroNoStderr = (prefixo: string, escrever: Escritor = escreverNoStderr) => (erro: Error) => {
  escrever(`[servidor-mcp] ${prefixo} ${textoSeguroParaLog(erro.message)}`);
};

/** Cria uma instancia nova de McpServer com as tools e o resource registrados. */
export function criarServidorMcp(deps: DependenciasServidor): McpServer {
  const server = new McpServer(INFO_SERVIDOR, {
    capabilities: { tools: {}, resources: {} },
    // Sem canal de volta: nada de elicitation push / shim legado.
    inputRequired: { legacyShim: false },
    requestState: { verify: deps.codec.verify.bind(deps.codec) },
  });
  server.server.onerror = deps.onerror ?? erroNoStderr('[server.onerror]');
  registrarTools(server, deps.servico, deps.codec);
  registrarPolitica(server, deps.servico);
  return server;
}

/** Handler web-standard (fetch) do endpoint MCP: stateless, JSON, so era 2026-07-28. */
export function criarHandlerMcp(deps: DependenciasServidor): McpHttpHandler {
  return createMcpHandler(() => criarServidorMcp(deps), {
    legacy: 'reject',
    responseMode: 'json',
    onerror: deps.onerror ?? erroNoStderr('[onerror]'),
  });
}
