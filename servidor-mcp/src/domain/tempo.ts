/**
 * Leitura de instantes ISO 8601 e calculos de janela no fuso de Sao Paulo (-03:00).
 *
 * Decisao: so aceitamos data e hora completas COM offset (Z ou +-HH:MM). Texto sem offset e
 * ambiguo e, como qualquer texto que nao seja um instante valido, vira "Intervalo invalido".
 */

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/;

const MINUTO_MS = 60_000;
const HORA_MS = 60 * MINUTO_MS;
const DIA_MS = 24 * HORA_MS;

/** Offset fixo da politica: Sao Paulo, -03:00 (sem horario de verao). */
export const OFFSET_SAO_PAULO_MS = -3 * HORA_MS;

/**
 * Sentido do arredondamento para o ms quando a fracao tem digitos nao nulos alem do 3o:
 * 'baixo' (piso) para inicios, 'cima' (teto) para fins. Assim o intervalo lido nunca e menor
 * que o real: `fim=10:00:00.0005` conta como 10:00:00.001 e nao passa raspando no limite.
 */
export type Arredondamento = 'baixo' | 'cima';

/** Devolve o instante em ms desde a epoca, ou undefined se o texto nao for um ISO 8601 valido com offset. */
export function lerInstante(texto: string, arredondar: Arredondamento = 'baixo'): number | undefined {
  const m = ISO.exec(texto);
  if (!m) return undefined;
  const [, a, me, d, h, mi, s = '0', frac = '', off = 'Z'] = m;
  const ano = Number(a);
  const mes = Number(me);
  const dia = Number(d);
  const hora = Number(h);
  const minuto = Number(mi);
  const segundo = Number(s);
  if (mes < 1 || mes > 12 || dia < 1 || hora > 23 || minuto > 59 || segundo > 59) return undefined;
  // Resolucao de ms: digitos alem do 3o arredondam conforme `arredondar` (zeros nao mudam nada).
  const subMs = arredondar === 'cima' && /[1-9]/.test(frac.slice(3)) ? 1 : 0;
  const ms = Number(frac.slice(0, 3).padEnd(3, '0'));
  // Nao usa Date.UTC: ele mapeia anos 0-99 para 1900-1999 (0026 viraria 1926).
  const data = new Date(0);
  data.setUTCFullYear(ano, mes - 1, dia);
  data.setUTCHours(hora, minuto, segundo, ms);
  if (data.getUTCDate() !== dia) return undefined; // ex.: 30 de fevereiro
  // O +1 ms vem depois da checagem da data: 23:59:59.9995 vira 00:00 do dia seguinte, como deve.
  const local = data.getTime() + subMs;

  let offsetMs = 0;
  if (off !== 'Z') {
    const oh = Number(off.slice(1, 3));
    const om = Number(off.slice(4, 6));
    if (oh > 23 || om > 59) return undefined;
    offsetMs = (off.startsWith('-') ? -1 : 1) * (oh * HORA_MS + om * MINUTO_MS);
  }
  return local - offsetMs;
}

/** Inicio (em ms, instante absoluto) do dia em Sao Paulo que contem o instante. */
export function inicioDoDiaSaoPaulo(instante: number): number {
  const local = instante + OFFSET_SAO_PAULO_MS;
  return Math.floor(local / DIA_MS) * DIA_MS - OFFSET_SAO_PAULO_MS;
}

export const JANELA_INICIO_MS = 8 * HORA_MS;
export const JANELA_FIM_MS = 20 * HORA_MS;
export const DURACAO_MAXIMA_MS = 2 * HORA_MS;
