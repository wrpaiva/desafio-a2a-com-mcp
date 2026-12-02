/**
 * Utilitarios de teste: ServicoSalas falso e servidor HTTP real em porta efemera,
 * dirigido por fetch com os mesmos headers e _meta que o validador envia.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { Politica, Reserva, Sala, ServicoSalas } from '../src/domain/contrato.js';
import { criarServidorHttp } from '../src/protocol/http.js';
import { criarCodecRequestState, type OpcoesCodec } from '../src/protocol/request-state.js';
import { criarHandlerMcp } from '../src/server.js';

export const SALAS: readonly Sala[] = [
  { id: 'sala-aquario', nome: 'Aquario', capacidade: 4, recursos: ['tv'] },
  { id: 'sala-mirante', nome: 'Mirante', capacidade: 20, recursos: ['projetor', 'quadro'] },
];

export const POLITICA: Politica = {
  versao: '2026-11-01',
  texto: 'versao: 2026-11-01\n\n- Reservas somente entre 08:00 e 20:00.\n',
};

export const RESERVA_EXISTENTE: Reserva = {
  id: 'res-0001',
  sala: 'sala-aquario',
  inicio: '2026-11-03T14:00:00-03:00',
  fim: '2026-11-03T15:00:00-03:00',
  responsavel: 'Marty',
};

/** Fake com comportamento padrao de sucesso; cada metodo pode ser sobrescrito. */
export function servicoFalso(sobrescritas: Partial<ServicoSalas> = {}): ServicoSalas {
  return {
    listarSalas: () => SALAS,
    consultarDisponibilidade: () => ({ livre: true, conflitos: [] }),
    reservar: (p) => ({ tipo: 'criada', reserva: { id: 'res-0003', ...p } }),
    alternativasPara: () => ['sala-fusca', 'sala-mirante'],
    politica: () => POLITICA,
    ...sobrescritas,
  };
}

export interface ServidorDeTeste {
  readonly url: string;
  readonly logs: string[];
  fechar(): Promise<void>;
}

export interface OpcoesServidorDeTeste {
  /** Segredo do requestState (padrao: aleatorio). Reusar o mesmo simula restart. */
  readonly chave?: Uint8Array;
  readonly codec?: OpcoesCodec;
}

export async function subirServidor(servico: ServicoSalas, opcoes: OpcoesServidorDeTeste = {}): Promise<ServidorDeTeste> {
  const logs: string[] = [];
  const codec = criarCodecRequestState(opcoes.chave ?? new Uint8Array(randomBytes(32)), opcoes.codec);
  const handler = criarHandlerMcp({ servico, codec, onerror: (e) => logs.push(`[onerror] ${e.message}`) });
  const http: Server = criarServidorHttp({ handler, escrever: (l) => logs.push(l) });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    logs,
    async fechar() {
      await handler.close();
      http.closeAllConnections();
      await new Promise<void>((ok) => http.close(() => ok()));
    },
  };
}

export interface RespostaMcp {
  readonly status: number;
  readonly corpo: {
    result?: Record<string, unknown> & {
      content?: { type: string; text?: string }[];
      structuredContent?: unknown;
      isError?: boolean;
    };
    error?: { code: number; message: string; data?: unknown };
  };
}

let proximoId = 0;

export async function chamarMcp(
  url: string,
  metodo: string,
  params: Record<string, unknown>,
  opcoes: { nome?: string; traceparent?: string; id?: string | number; capabilities?: Record<string, unknown> } = {},
): Promise<RespostaMcp> {
  const meta: Record<string, unknown> = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': opcoes.capabilities ?? { elicitation: { form: {} } },
  };
  if (opcoes.traceparent) meta['traceparent'] = opcoes.traceparent;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': '2026-07-28',
    'Mcp-Method': metodo,
  };
  if (opcoes.nome) headers['Mcp-Name'] = opcoes.nome;
  const corpo = { jsonrpc: '2.0', id: opcoes.id ?? `t-${++proximoId}`, method: metodo, params: { ...params, _meta: meta } };
  const r = await fetch(`${url}/mcp`, { method: 'POST', headers, body: JSON.stringify(corpo) });
  return { status: r.status, corpo: (await r.json()) as RespostaMcp['corpo'] };
}

export function chamarTool(url: string, nome: string, args: Record<string, unknown>, traceparent?: string) {
  return chamarMcp(url, 'tools/call', { name: nome, arguments: args }, traceparent ? { nome, traceparent } : { nome });
}

/** Junta os blocos de texto como o validador (`texto(result)`). */
export function texto(r: RespostaMcp): string {
  return (r.corpo.result?.content ?? []).map((c) => c.text ?? '').join(' ');
}
