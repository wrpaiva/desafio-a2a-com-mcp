/** Regras puras de sala: validacao de politica, sobreposicao e alternativas. */
import { ErroDominio, MENSAGENS, type PedidoIntervalo, type Reserva, type Sala } from './contrato.js';
import { DURACAO_MAXIMA_MS, inicioDoDiaSaoPaulo, JANELA_FIM_MS, JANELA_INICIO_MS, lerInstante } from './tempo.js';

export interface Intervalo {
  readonly inicio: number;
  readonly fim: number;
}

export const MAX_ALTERNATIVAS = 3;

/**
 * Valida na ordem: sala existe, fim > inicio, janela 08:00-20:00 (-03:00), duracao <= 2h.
 * ISO invalido ou sem offset conta como intervalo invalido. Datas passadas sao aceitas.
 */
export function validarPedido(salas: readonly Sala[], pedido: PedidoIntervalo): { sala: Sala; intervalo: Intervalo } {
  const sala = salas.find((s) => s.id === pedido.sala);
  if (!sala) throw new ErroDominio(MENSAGENS.salaInexistente(pedido.sala));

  // Conservador: inicio arredonda para baixo e fim para cima (fracao abaixo do ms nunca encolhe o intervalo).
  const inicio = lerInstante(pedido.inicio, 'baixo');
  const fim = lerInstante(pedido.fim, 'cima');
  if (inicio === undefined || fim === undefined || fim <= inicio) throw new ErroDominio(MENSAGENS.intervalo);

  const dia = inicioDoDiaSaoPaulo(inicio);
  if (inicio - dia < JANELA_INICIO_MS || fim - dia > JANELA_FIM_MS) throw new ErroDominio(MENSAGENS.foraDaJanela);

  if (fim - inicio > DURACAO_MAXIMA_MS) throw new ErroDominio(MENSAGENS.duracao);

  return { sala, intervalo: { inicio, fim } };
}

/** Sobreposicao estrita: intervalos adjacentes (fim == inicio do outro) nao conflitam. */
export function sobrepoe(a: Intervalo, b: Intervalo): boolean {
  return a.inicio < b.fim && a.fim > b.inicio;
}

function intervaloDe(r: Reserva): Intervalo | undefined {
  const inicio = lerInstante(r.inicio, 'baixo');
  const fim = lerInstante(r.fim, 'cima');
  return inicio === undefined || fim === undefined ? undefined : { inicio, fim };
}

export function conflitos(reservas: readonly Reserva[], salaId: string, intervalo: Intervalo): Reserva[] {
  return reservas.filter((r) => {
    if (r.sala !== salaId) return false;
    const existente = intervaloDe(r);
    return existente !== undefined && sobrepoe(intervalo, existente);
  });
}

/**
 * Salas diferentes da pedida, livres no intervalo, com capacidade >= a da pedida; capacidade asc, id asc; ate 3.
 * No retry MRTR `pedida` e a sala original (salaBase); a escolhida, ocupada, sai pelo filtro de livres.
 */
export function alternativas(salas: readonly Sala[], reservas: readonly Reserva[], pedida: Sala, intervalo: Intervalo): string[] {
  return salas
    .filter((s) => s.id !== pedida.id && s.capacidade >= pedida.capacidade)
    .filter((s) => conflitos(reservas, s.id, intervalo).length === 0)
    .sort((a, b) => a.capacidade - b.capacidade || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_ALTERNATIVAS)
    .map((s) => s.id);
}
