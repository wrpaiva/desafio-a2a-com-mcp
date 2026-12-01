import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { ErroDominio, type ResultadoReserva, type ServicoSalas } from '../domain/contrato.js';
import { responderConflito } from './conflito-reserva.js';
import { resultadoErro, resultadoJson } from './resultado.js';

export const PedidoReservaIn = z.object({
  sala: z.string(),
  inicio: z.string(),
  fim: z.string(),
  responsavel: z.string(),
});

const textoOuNulo = z.string().nullable();

/**
 * Forma do exemplos/wire/01: campos anulaveis para servir tambem ao resultado
 * de recusa da fase 03 (`reservado: false` + `motivo`).
 */
export const ReservaOut = z.object({
  reserva: textoOuNulo,
  reservado: z.boolean(),
  sala: textoOuNulo,
  inicio: textoOuNulo,
  fim: textoOuNulo,
  responsavel: textoOuNulo,
  politica: textoOuNulo,
  motivo: textoOuNulo,
});

export function registrarReservarSala(server: McpServer, servico: ServicoSalas): void {
  server.registerTool(
    'reservar_sala',
    {
      description: 'Reserva uma sala. Se o intervalo estiver ocupado, pergunta qual alternativa usar.',
      inputSchema: PedidoReservaIn,
      outputSchema: ReservaOut,
    },
    (pedido, ctx) => {
      // TODO fase 03: se ctx.mcpReq.requestState() trouxer payload, e um retry MRTR:
      // usar os argumentos selados (ignorar `pedido`) e ctx.mcpReq.inputResponses.
      let resultado: ResultadoReserva;
      try {
        resultado = servico.reservar(pedido);
      } catch (erro) {
        if (erro instanceof ErroDominio) return resultadoErro(erro.message);
        throw erro;
      }
      if (resultado.tipo === 'conflito') {
        return responderConflito({ pedido, alternativas: resultado.alternativas, ctx });
      }
      return reservaCriada(resultado.reserva, servico.politica().versao);
    },
  );
}

function reservaCriada(
  reserva: Extract<ResultadoReserva, { tipo: 'criada' }>['reserva'],
  versaoPolitica: string,
): CallToolResult {
  return resultadoJson({
    reserva: reserva.id,
    reservado: true,
    sala: reserva.sala,
    inicio: reserva.inicio,
    fim: reserva.fim,
    responsavel: reserva.responsavel,
    politica: versaoPolitica,
    motivo: null,
  });
}
