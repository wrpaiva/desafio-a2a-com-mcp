/**
 * Resposta da reserva quando o intervalo esta ocupado e ha alternativas.
 *
 * SEAM DA FASE 03 (MRTR): esta funcao e o unico ponto a trocar. Na fase 03 ela
 * passa a devolver `inputRequired({ inputRequests: { <chave>: inputRequired.elicit(...) },
 * requestState: await codec.mint({...}, ctx) })` com `alternativas` no enum, e o
 * handler de reservar_sala ganha o caminho de retry (ctx.mcpReq.requestState()).
 * Por enquanto devolve isError com texto explicito.
 */
import type { CallToolResult, InputRequiredResult, ServerContext } from '@modelcontextprotocol/server';
import type { PedidoReserva } from '../domain/contrato.js';
import { resultadoErro } from './resultado.js';

export const MENSAGEM_CONFLITO_PENDENTE =
  'Sala ocupada no intervalo; escolha de alternativa (input_required) pendente fase 03';

export interface Conflito {
  readonly pedido: PedidoReserva;
  /** Ids das alternativas, ja ordenados pelo dominio (1 a 3). */
  readonly alternativas: readonly string[];
  readonly ctx: ServerContext;
}

export function responderConflito(conflito: Conflito): CallToolResult | InputRequiredResult {
  return resultadoErro(`${MENSAGEM_CONFLITO_PENDENTE}: alternativas ${conflito.alternativas.join(', ')}`);
}
