/**
 * Fabrica do servidor MCP (stateless): um McpServer novo por request HTTP.
 * O ServicoSalas (estado de dominio, reservas em memoria) e injetado e vive fora
 * da fabrica, como singleton do processo.
 *
 * Validacao de _meta, headers espelhados, capabilities, tool/resource desconhecido
 * e requestState adulterado ficam a cargo do SDK (evidencia em docs/POC-MCP.md).
 */
import {
  createMcpHandler,
  McpServer,
  type McpHttpHandler,
  type RequestStateCodec,
} from '@modelcontextprotocol/server';
import type { ServicoSalas } from './domain/contrato.js';
import { registrarPolitica } from './resources/politica.js';
import { registrarTools } from './tools/index.js';

export const INFO_SERVIDOR = { name: 'central-de-salas', version: '1.0.0' } as const;

export interface DependenciasServidor {
  readonly servico: ServicoSalas;
  /** Codec do requestState (fase 03). Quando presente, o SDK verifica o estado antes do handler. */
  readonly codec?: RequestStateCodec<unknown>;
  /** Destino de erros internos do SDK (motivo real de rejeicoes). Padrao: stderr. */
  readonly onerror?: (erro: Error) => void;
}

const erroNoStderr = (prefixo: string) => (erro: Error) => {
  process.stderr.write(`[servidor-mcp] ${prefixo} ${erro.message}\n`);
};

/** Cria uma instancia nova de McpServer com as tools e o resource registrados. */
export function criarServidorMcp(deps: DependenciasServidor): McpServer {
  const server = new McpServer(INFO_SERVIDOR, {
    capabilities: { tools: {}, resources: {} },
    // Sem canal de volta: nada de elicitation push / shim legado.
    inputRequired: { legacyShim: false },
    ...(deps.codec ? { requestState: { verify: deps.codec.verify.bind(deps.codec) } } : {}),
  });
  server.server.onerror = deps.onerror ?? erroNoStderr('[server.onerror]');
  registrarTools(server, deps.servico);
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
