/**
 * Pecas compartilhadas da ponte A2A <-> MCP: dependencias, mensagens fixas do
 * agente e o mapeamento de um ResultadoTool para o estado da Task.
 *
 * Regra de ouro: o requestState (e o `pendente` inteiro) nunca entra em
 * mensagem, artifact, log ou ErroA2A. No FAILED vai so o texto da tool ou uma
 * mensagem generica fixa.
 */
import type { ClienteMcp, ContextoChamada, ResultadoTool } from '../mcp/contrato.js';
import { filhoDe, type CamposLog } from '../observability/traceparent.js';
import type { Mensagem } from '../task/contrato.js';
import type { GeradorId } from '../task/ids.js';
import { registrarArtefato, transitar, type Pendente, type RegistroTarefa } from '../task/registro.js';

export type FuncaoLog = (evento: string, campos?: CamposLog) => void;

export interface DepsPonte {
  readonly clienteMcp: ClienteMcp;
  readonly log: FuncaoLog;
  readonly gerarId: GeradorId;
}

export const TOOL_RESERVA = 'reservar_sala';

/** Mensagens fixas (deterministicas) do agente. */
export const MENSAGENS = {
  falhaMcp: 'Falha ao processar o pedido no servidor MCP',
  respostaInesperada: 'Resposta inesperada do servidor MCP',
  pedidoInvalido: (motivo: string) => `Pedido invalido: ${motivo}`,
  escolhaSemTask:
    'Pedido invalido: escolha so vale como continuacao de uma Task pausada (envie o taskId); esperado: reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>',
  alternativas: (alts: readonly string[]) => `alternativas: ${alts.join(', ')}`,
  confirmada: (reserva: string, sala: string) => `Reserva ${reserva} confirmada na ${sala}.`,
  recusada: 'Reserva recusada: nenhuma sala foi reservada.',
} as const;

/** Contexto MCP de UM request da Task: mesmo trace-id, span-id novo. */
export function ctxMcp(reg: RegistroTarefa): ContextoChamada {
  return { traceparent: filhoDe(reg.traceparent) };
}

export function mensagemAgente(reg: RegistroTarefa, texto: string, deps: DepsPonte): Mensagem {
  return {
    messageId: deps.gerarId('msg'),
    role: 'ROLE_AGENT',
    parts: [{ text: texto }],
    taskId: reg.id,
    contextId: reg.contextId,
  };
}

/** Muda de estado com mensagem do agente (status.message + history) e loga. */
export function mudarEstado(
  reg: RegistroTarefa,
  estado: Parameters<typeof transitar>[1],
  texto: string,
  deps: DepsPonte,
): void {
  transitar(reg, estado, mensagemAgente(reg, texto, deps));
  deps.log('tarefa.estado', { task: reg.id, estado });
}

/** FAILED com mensagem generica fixa; o detalhe (sanitizado) so vai para o log. */
export function falharPorErro(reg: RegistroTarefa, erro: unknown, deps: DepsPonte, ocultar?: string): void {
  const bruto = erro instanceof Error ? erro.message : String(erro);
  const detalhe = ocultar ? bruto.split(ocultar).join('[omitido]') : bruto;
  const codigo = typeof (erro as { codigo?: unknown } | null)?.codigo === 'number' ? (erro as { codigo: number }).codigo : undefined;
  deps.log('mcp.falha', { task: reg.id, codigo, erro: detalhe });
  mudarEstado(reg, 'TASK_STATE_FAILED', MENSAGENS.falhaMcp, deps);
}

function texto(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** Como o resultado de uma resposta de recusa (decline) deve ser tratado. */
export type Modo = 'reserva' | 'recusa';

/**
 * Aplica o resultado de reservar_sala (chamada inicial ou retry) a Task, que
 * deve estar em WORKING:
 * - isError -> FAILED com o texto exato da tool (status.message + history);
 * - input_required -> INPUT_REQUIRED com `alternativas: a, b`, guardando `pendente`;
 * - sucesso -> COMPLETED com artifact `reserva` (modo reserva) ou CANCELED (modo recusa,
 *   so se `structuredContent.reservado === false`; qualquer outra coisa -> FAILED generico).
 */
export function aplicarResultado(
  reg: RegistroTarefa,
  resultado: ResultadoTool,
  original: { toolName: string; argumentos: Readonly<Record<string, unknown>> },
  modo: Modo,
  deps: DepsPonte,
): void {
  if (resultado.tipo === 'input_required') {
    if (resultado.alternativas.length === 0 || modo === 'recusa') {
      deps.log('mcp.inesperado', { task: reg.id, tipo: resultado.tipo, alternativas: resultado.alternativas.length });
      mudarEstado(reg, 'TASK_STATE_FAILED', MENSAGENS.respostaInesperada, deps);
      return;
    }
    const pendente: Pendente = {
      toolName: original.toolName,
      argumentos: original.argumentos,
      chave: resultado.chave,
      requestState: resultado.requestState,
      alternativas: [...resultado.alternativas],
    };
    reg.pendente = pendente;
    reg.repeticoesPausa = 0;
    // A PONTE (ida): MCP `resultType: input_required` -> A2A TASK_STATE_INPUT_REQUIRED.
    mudarEstado(reg, 'TASK_STATE_INPUT_REQUIRED', MENSAGENS.alternativas(pendente.alternativas), deps);
    return;
  }

  if (resultado.isError) {
    mudarEstado(reg, 'TASK_STATE_FAILED', texto(resultado.texto) ?? MENSAGENS.respostaInesperada, deps);
    return;
  }

  if (modo === 'recusa') {
    // CANCELED so com a resposta de recusa do contrato (complete, sem isError, reservado=false).
    if (resultado.estruturado?.reservado !== false) {
      deps.log('mcp.inesperado', { task: reg.id, tipo: 'recusa' });
      mudarEstado(reg, 'TASK_STATE_FAILED', MENSAGENS.respostaInesperada, deps);
      return;
    }
    mudarEstado(reg, 'TASK_STATE_CANCELED', MENSAGENS.recusada, deps);
    return;
  }

  const e = resultado.estruturado ?? {};
  const reserva = texto(e.reserva);
  const sala = texto(e.sala);
  if (e.reservado !== true || reserva === undefined || sala === undefined || reg.politica === undefined) {
    deps.log('mcp.inesperado', { task: reg.id, tipo: 'completo' });
    mudarEstado(reg, 'TASK_STATE_FAILED', MENSAGENS.respostaInesperada, deps);
    return;
  }
  const conteudo = {
    reserva,
    sala,
    inicio: e.inicio,
    fim: e.fim,
    responsavel: e.responsavel,
    politica: reg.politica,
  };
  registrarArtefato(reg, {
    artifactId: deps.gerarId('art'),
    name: 'reserva',
    parts: [{ text: JSON.stringify(conteudo) }],
  });
  mudarEstado(reg, 'TASK_STATE_COMPLETED', MENSAGENS.confirmada(reserva, sala), deps);
}
