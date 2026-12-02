/**
 * Servidor node:http do endpoint unico /mcp.
 *
 * So faz tres coisas: roteia /mcp (outros caminhos: 404), le e loga o corpo
 * (method/id/traceparent no stderr) e delega ao handler do SDK com o corpo ja
 * parseado. Toda validacao de protocolo e do SDK.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { FetchLikeMcpHandler, NodeIncomingMessageLike } from '@modelcontextprotocol/node';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { escreverNoStderr, registrarRequests, textoSeguroParaLog, type Escritor } from './log.js';

export const CAMINHO_MCP = '/mcp';
/** Mesmo limite padrao do SDK (4 MiB). */
export const LIMITE_CORPO_BYTES = 4 * 1024 * 1024;

export interface OpcoesServidorHttp {
  readonly handler: FetchLikeMcpHandler;
  readonly escrever?: Escritor;
}

function responderJson(res: ServerResponse, status: number, corpo: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(corpo));
}

class CorpoGrandeDemais extends Error {}

async function lerCorpo(req: IncomingMessage): Promise<string> {
  const partes: Buffer[] = [];
  let total = 0;
  for await (const parte of req) {
    const buf = parte as Buffer;
    total += buf.length;
    if (total > LIMITE_CORPO_BYTES) throw new CorpoGrandeDemais();
    partes.push(buf);
  }
  return Buffer.concat(partes).toString('utf8');
}

/**
 * IncomingMessage e estruturalmente compativel com o tipo duck-typed do adapter;
 * so o `exactOptionalPropertyTypes` do projeto recusa `method?: string | undefined`.
 */
function comoNode(req: IncomingMessage): NodeIncomingMessageLike {
  return req as unknown as NodeIncomingMessageLike;
}

function headerUnico(valor: string | string[] | undefined): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}

export function criarServidorHttp(opcoes: OpcoesServidorHttp): Server {
  const escrever = opcoes.escrever ?? escreverNoStderr;
  const paraNode = toNodeHandler(opcoes.handler, {
    onerror: (e) => escrever(`[servidor-mcp] [adapter] ${textoSeguroParaLog(e.message)}`),
  });

  return createServer((req, res) => {
    void atender(req, res).catch((e: unknown) => {
      escrever(`[servidor-mcp] erro inesperado: ${textoSeguroParaLog(e instanceof Error ? e.message : String(e))}`);
      if (!res.headersSent) responderJson(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } });
      else res.end();
    });
  });

  async function atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const caminho = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (caminho !== CAMINHO_MCP) {
      responderJson(res, 404, { erro: 'nao encontrado' });
      return;
    }
    if (req.method !== 'POST') {
      escrever(`[mcp] http=${req.method ?? '-'} (sem corpo JSON-RPC)`);
      await paraNode(comoNode(req), res);
      return;
    }

    let bruto: string;
    try {
      bruto = await lerCorpo(req);
    } catch (e) {
      if (e instanceof CorpoGrandeDemais) {
        escrever('[mcp] method=- id=- traceparent=- (corpo acima do limite)');
        responderJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body too large' } });
        return;
      }
      throw e;
    }

    let corpo: unknown;
    try {
      corpo = JSON.parse(bruto);
    } catch {
      escrever('[mcp] method=- id=- traceparent=- (JSON invalido)');
      responderJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }

    registrarRequests(corpo, headerUnico(req.headers['mcp-name']), escrever);
    await paraNode(comoNode(req), res, corpo);
  }
}
