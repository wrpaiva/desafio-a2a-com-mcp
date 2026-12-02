/**
 * MRTR de reservar_sala (a ponte do lado MCP).
 *
 * Conflito com alternativas: a tool TERMINA a resposta com `resultType: "input_required"`
 * (uma elicitation form com `sala` em enum) e um requestState selado pelo codec com tudo o
 * que o retry precisa. O servidor nao guarda nada entre as duas chamadas, entao o retry
 * funciona mesmo depois de reiniciar o processo (com o mesmo segredo), e o mesmo estado
 * pode ser reapresentado enquanto nao expirar. O prazo e o do PRIMEIRO conflito: estados
 * reemitidos na mesma pausa herdam `prazo` (ver CodecRequestState).
 *
 * Retry: o SDK ja verificou o estado (HMAC, TTL, metodo) antes do handler; falha vira
 * -32602 no fio. Aqui so se usa o payload verificado. Os argumentos reenviados pelo
 * cliente sao ignorados: valem os selados.
 *
 * Capability: se o cliente nao declarou `elicitation.form`, o SDK recusa o input_required
 * com -32021 + data.requiredCapabilities e HTTP 400 (nativo).
 */
import {
  inputRequired,
  inputResponse,
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type InputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { PedidoReserva } from '../domain/contrato.js';
import type { CodecRequestState } from '../protocol/request-state.js';
import { resultadoJson } from './resultado.js';

/** Chave de `inputRequests` escolhida pelo servidor; o cliente devolve a mesma. */
export const CHAVE_ESCOLHA = 'escolha_de_sala';
export const MENSAGEM_ESCOLHA = 'A sala pedida esta ocupada nesse intervalo. Escolha uma alternativa.';
export const TOOL_RESERVAR = 'reservar_sala';

/** Payload selado no requestState (assinado, nao cifrado: nada secreto aqui). */
export const EstadoEscolhaSala = z.object({
  v: z.literal(1),
  tool: z.literal(TOOL_RESERVAR),
  chave: z.string().min(1),
  pedido: z.object({ sala: z.string(), inicio: z.string(), fim: z.string(), responsavel: z.string() }),
  alternativas: z.array(z.string()).min(1),
  /** Fim da pausa (unix, segundos), fixado no primeiro conflito. Ausente: estado antigo, vale o TTL. */
  prazo: z.number().int().optional(),
});
export type EstadoEscolhaSala = z.infer<typeof EstadoEscolhaSala>;

export type CodecEstado = CodecRequestState;

export type Escolha =
  | { readonly tipo: 'aceita'; readonly sala: string }
  | { readonly tipo: 'recusada'; readonly motivo: 'recusado' | 'cancelado' }
  /** Resposta ausente, sem `sala` ou fora do enum selado: perguntar de novo. */
  | { readonly tipo: 'invalida' };

/** Primeiro conflito: sela o pedido original e pede a escolha. */
export async function pedirEscolha(
  codec: CodecEstado,
  ctx: ServerContext,
  pedido: PedidoReserva,
  alternativas: readonly string[],
): Promise<InputRequiredResult> {
  const estado: EstadoEscolhaSala = {
    v: 1,
    tool: TOOL_RESERVAR,
    chave: CHAVE_ESCOLHA,
    pedido: { sala: pedido.sala, inicio: pedido.inicio, fim: pedido.fim, responsavel: pedido.responsavel },
    alternativas: [...alternativas],
    prazo: codec.novoPrazo(),
  };
  return pedirDeNovo(codec, ctx, estado);
}

/** Emite (de novo) o input_required a partir de um estado; o prazo da pausa nao recomeca. */
export async function pedirDeNovo(codec: CodecEstado, ctx: ServerContext, selado: EstadoEscolhaSala): Promise<InputRequiredResult> {
  // Estado selado antes do prazo absoluto (sem `prazo`): fixa o prazo agora, na primeira
  // reemissao. Sem isso cada nova pergunta mintaria com TTL cheio de novo, e a pausa de um
  // estado antigo nunca acabaria enquanto o cliente continuasse respondendo.
  const estado: EstadoEscolhaSala = { ...selado, prazo: selado.prazo ?? codec.novoPrazo() };
  return inputRequired({
    inputRequests: {
      [estado.chave]: inputRequired.elicit({
        message: MENSAGEM_ESCOLHA,
        requestedSchema: {
          type: 'object',
          properties: {
            sala: {
              type: 'string',
              title: 'Sala',
              description: 'Sala alternativa escolhida',
              enum: [...estado.alternativas],
            },
          },
          required: ['sala'],
        },
      }),
    },
    requestState: await codec.mint(estado, ctx, estado.prazo),
  });
}

/**
 * Le o payload ja verificado pelo SDK. `undefined` = primeira chamada (sem requestState).
 * Estado adulterado/expirado nem chega aqui: o verify do codec falha antes e o SDK
 * responde -32602. Ja um payload de outro formato (assinado por nos, mas nao para esta
 * tool) lanca este ProtocolError dentro do handler, e o McpServer converte qualquer
 * erro do handler em resultado `isError` com a mensagem; nao vira erro JSON-RPC.
 */
export function lerEstadoSelado(ctx: ServerContext): EstadoEscolhaSala | undefined {
  const bruto = ctx.mcpReq.requestState();
  if (bruto === undefined) return undefined;
  const estado = EstadoEscolhaSala.safeParse(bruto);
  if (!estado.success) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'requestState nao pertence a reservar_sala');
  }
  return estado.data;
}

/** Interpreta `inputResponses[chave]` contra as alternativas seladas (nunca contra os argumentos). */
export function lerEscolha(ctx: ServerContext, estado: EstadoEscolhaSala): Escolha {
  const resposta = inputResponse(ctx.mcpReq.inputResponses, estado.chave);
  if (resposta.kind !== 'elicit') return { tipo: 'invalida' };
  if (resposta.action === 'decline') return { tipo: 'recusada', motivo: 'recusado' };
  if (resposta.action === 'cancel') return { tipo: 'recusada', motivo: 'cancelado' };
  const sala = resposta.content?.['sala'];
  if (typeof sala !== 'string' || !estado.alternativas.includes(sala)) return { tipo: 'invalida' };
  return { tipo: 'aceita', sala };
}

/** Resultado `complete` sem reserva (decline/cancel): sem isError, `reservado: false`. */
export function naoReservado(motivo: string): CallToolResult {
  return resultadoJson({
    reserva: null,
    reservado: false,
    sala: null,
    inicio: null,
    fim: null,
    responsavel: null,
    politica: null,
    motivo,
  });
}
