import type { CallToolResult, InputRequiredResult, McpServer, ServerContext } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { ErroDominio, type OpcoesReserva, type PedidoReserva, type ResultadoReserva, type ServicoSalas } from '../domain/contrato.js';
import {
  lerEscolha,
  lerEstadoSelado,
  naoReservado,
  pedirDeNovo,
  pedirEscolha,
  TOOL_RESERVAR,
  type CodecEstado,
  type EstadoEscolhaSala,
} from './conflito-reserva.js';
import { campoHorario, campoResponsavel, campoSala } from './entrada.js';
import { resultadoErro, resultadoJson } from './resultado.js';

/** Limites de tamanho: ver entrada.ts. No retry os argumentos reenviados passam pelo mesmo schema. */
export const PedidoReservaIn = z.object({
  sala: campoSala,
  inicio: campoHorario,
  fim: campoHorario,
  responsavel: campoResponsavel,
});

const textoOuNulo = z.string().nullable();

/**
 * Forma do exemplos/wire/01: campos anulaveis para servir tambem ao resultado
 * de recusa (`reservado: false` + `motivo`, exemplos/wire/11).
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

type Resposta = CallToolResult | InputRequiredResult;

export function registrarReservarSala(server: McpServer, servico: ServicoSalas, codec: CodecEstado): void {
  server.registerTool(
    TOOL_RESERVAR,
    {
      description: 'Reserva uma sala. Se o intervalo estiver ocupado, pergunta qual alternativa usar.',
      inputSchema: PedidoReservaIn,
      outputSchema: ReservaOut,
    },
    async (pedido, ctx): Promise<Resposta> => {
      const estado = lerEstadoSelado(ctx);
      if (estado === undefined) {
        return tentarReservar(servico, pedido, (alternativas) => pedirEscolha(codec, ctx, pedido, alternativas));
      }
      return retomar(servico, codec, ctx, estado);
    },
  );
}

/** Retry MRTR: so o estado selado e a resposta do cliente contam; `pedido` reenviado e ignorado. */
async function retomar(
  servico: ServicoSalas,
  codec: CodecEstado,
  ctx: ServerContext,
  estado: EstadoEscolhaSala,
): Promise<Resposta> {
  const escolha = lerEscolha(ctx, estado);
  switch (escolha.tipo) {
    case 'recusada':
      return naoReservado(escolha.motivo);
    case 'invalida':
      // Pergunta de novo com as alternativas ATUAIS (outra Task pode ter ocupado uma delas
      // nesse meio tempo) e o mesmo prazo: repetir escolhas invalidas nao estende a pausa.
      return perguntarDeNovo(servico, codec, ctx, estado);
    case 'aceita':
      // A sala escolhida pode ter sido ocupada nesse meio tempo: o dominio decide de novo, com
      // as alternativas relativas a sala pedida originalmente (salaBase). O estado reemitido
      // continua selando o pedido original, entao um novo retry mantem a mesma base.
      return tentarReservar(
        servico,
        { ...estado.pedido, sala: escolha.sala },
        (alternativas) => pedirDeNovo(codec, ctx, { ...estado, alternativas: [...alternativas] }),
        { salaBase: estado.pedido.sala },
      );
  }
}

async function perguntarDeNovo(
  servico: ServicoSalas,
  codec: CodecEstado,
  ctx: ServerContext,
  estado: EstadoEscolhaSala,
): Promise<Resposta> {
  let alternativas: readonly string[];
  try {
    alternativas = servico.alternativasPara(estado.pedido);
  } catch (erro) {
    if (erro instanceof ErroDominio) return resultadoErro(erro.message);
    throw erro;
  }
  return pedirDeNovo(codec, ctx, { ...estado, alternativas: [...alternativas] });
}

async function tentarReservar(
  servico: ServicoSalas,
  pedido: PedidoReserva,
  emConflito: (alternativas: readonly string[]) => Promise<InputRequiredResult>,
  opcoes?: OpcoesReserva,
): Promise<Resposta> {
  let resultado: ResultadoReserva;
  try {
    resultado = opcoes === undefined ? servico.reservar(pedido) : servico.reservar(pedido, opcoes);
  } catch (erro) {
    if (erro instanceof ErroDominio) return resultadoErro(erro.message);
    throw erro;
  }
  if (resultado.tipo === 'conflito') return emConflito(resultado.alternativas);
  return reservaCriada(resultado.reserva, servico.politica().versao);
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
