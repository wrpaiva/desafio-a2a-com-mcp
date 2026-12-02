/**
 * Contrato entre o dominio (regras de sala) e a camada MCP (tools/resources).
 *
 * O dominio nao conhece o SDK do MCP. A camada MCP nao conhece regra de sala:
 * ela traduz ErroDominio em resultado com isError e ResultadoReserva em resposta.
 */

export interface Sala {
  readonly id: string;
  readonly nome: string;
  readonly capacidade: number;
  readonly recursos: readonly string[];
}

export interface Reserva {
  readonly id: string;
  readonly sala: string;
  /** ISO 8601 exatamente como recebido (ex.: 2026-11-03T09:00:00-03:00). */
  readonly inicio: string;
  readonly fim: string;
  readonly responsavel: string;
}

export interface PedidoIntervalo {
  readonly sala: string;
  readonly inicio: string;
  readonly fim: string;
}

export interface PedidoReserva extends PedidoIntervalo {
  readonly responsavel: string;
}

export interface Disponibilidade {
  readonly livre: boolean;
  /** Reservas existentes que se sobrepoem ao intervalo pedido. Vazio quando livre. */
  readonly conflitos: readonly Reserva[];
}

export type ResultadoReserva =
  | { readonly tipo: 'criada'; readonly reserva: Reserva }
  /** Ids das salas alternativas, ja na ordem da regra (capacidade asc, id asc), 1 a 3 itens. */
  | { readonly tipo: 'conflito'; readonly alternativas: readonly string[] };

export interface Politica {
  /** Valor da primeira linha `versao: <valor>` (ex.: 2026-11-01). */
  readonly versao: string;
  /** Conteudo integral e original de dados/politica-de-uso.md. */
  readonly texto: string;
}

/** Mensagens exatas exigidas pelo validador. Nao alterar o texto. */
export const MENSAGENS = {
  salaInexistente: (id: string) => `Sala inexistente: ${id}`,
  foraDaJanela: 'Fora da janela de uso: a politica permite reservas entre 08:00 e 20:00',
  duracao: 'Duracao acima do limite: a politica permite no maximo 2 horas',
  intervalo: 'Intervalo invalido: fim deve ser posterior a inicio',
  semAlternativa: 'Sem alternativas disponiveis no intervalo',
} as const;

/** Erro de regra de negocio. `message` e exatamente um dos textos de MENSAGENS. */
export class ErroDominio extends Error {
  override readonly name = 'ErroDominio';
}

export interface OpcoesReserva {
  /**
   * Sala que define a regra de alternativas em caso de conflito (capacidade >= a dela,
   * excluida ela mesma). Padrao: `pedido.sala`. Usada no retry MRTR: a sala escolhida
   * pode ter sido ocupada nesse meio tempo, e as novas alternativas continuam relativas
   * a sala pedida originalmente. Inexistente: ErroDominio(salaInexistente), so no conflito.
   */
  readonly salaBase?: string;
}

export interface ServicoSalas {
  listarSalas(): readonly Sala[];
  /** Valida sala e politica (lanca ErroDominio) e devolve a disponibilidade. */
  consultarDisponibilidade(pedido: PedidoIntervalo): Disponibilidade;
  /**
   * Valida sala e politica (lanca ErroDominio). Livre: cria e devolve a reserva.
   * Ocupado com alternativas: devolve 'conflito' sem criar nada.
   * Ocupado sem alternativas: lanca ErroDominio(MENSAGENS.semAlternativa).
   * Alternativas relativas a `opcoes.salaBase` quando informada (ver OpcoesReserva).
   */
  reservar(pedido: PedidoReserva, opcoes?: OpcoesReserva): ResultadoReserva;
  /**
   * So leitura: valida o pedido (lanca ErroDominio) e devolve as alternativas ATUAIS a
   * `pedido.sala` no intervalo (mesma regra do conflito). Sem nenhuma: ErroDominio(semAlternativa).
   * Usada para perguntar de novo no MRTR sem reservar nada.
   */
  alternativasPara(pedido: PedidoIntervalo): readonly string[];
  politica(): Politica;
}
