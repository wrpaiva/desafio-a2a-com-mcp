/**
 * W3C Trace Context (level 1): leitura e derivacao do header `traceparent`,
 * mais um logger de uma linha para o stderr do agente. Modulo puro (sem I/O),
 * exceto `logAgente`, cujo destino padrao e o stderr.
 *
 * Uso esperado pela Task A2A:
 * - `lerTraceparent(header)` uma vez, ao receber o SendMessage. Header invalido
 *   conta como ausente (spec: "MUST ignore"), nunca como erro A2A.
 * - Guardar o `Traceparent` na Task e, para CADA request MCP dela (tools/list,
 *   resources/read, tools/call e o retry MRTR), mandar `filhoDe(pai)` em
 *   `_meta.traceparent`: o trace-id fica igual, o span-id e novo.
 * - Sem header do cliente, o chamador decide: `novoTraceparent()` gera um trace
 *   proprio do agente (util para correlacionar no stderr do MCP), ou omite o
 *   `_meta.traceparent`. Este modulo so oferece o gerador; nao decide.
 */

import { randomBytes } from 'node:crypto';

export interface Traceparent {
  /** 2 hex minusculos; nunca `ff`. */
  readonly versao: string;
  /** 32 hex minusculos, nao todo zero. */
  readonly traceId: string;
  /** 16 hex minusculos, nao todo zero (span-id de quem enviou). */
  readonly parentId: string;
  /** 2 hex minusculos (bit 0 = sampled). */
  readonly flags: string;
}

const VERSAO_SUPORTADA = '00';
const PADRAO = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;
const TRACE_ZERO = '0'.repeat(32);
const SPAN_ZERO = '0'.repeat(16);

/**
 * Parse estrito do header. Retorna `undefined` para ausente ou invalido:
 * maiusculas, tamanhos errados, versao `ff`, trace-id/parent-id todo zero,
 * ou versao `00` com conteudo extra. Versoes futuras podem ter campos extras
 * depois de um `-` (a spec manda ler os 4 primeiros campos). Espacos/tabs
 * em volta (OWS do HTTP) sao tolerados.
 */
export function lerTraceparent(header: string | undefined): Traceparent | undefined {
  if (header === undefined) return undefined;
  const m = PADRAO.exec(header.trim());
  if (m === null) return undefined;
  const [, versao, traceId, parentId, flags, extra] = m;
  if (versao === undefined || traceId === undefined || parentId === undefined || flags === undefined) {
    return undefined;
  }
  if (versao === 'ff') return undefined;
  if (versao === VERSAO_SUPORTADA && extra !== undefined) return undefined;
  if (traceId === TRACE_ZERO || parentId === SPAN_ZERO) return undefined;
  return { versao, traceId, parentId, flags };
}

/** Serializa em versao 00 (a unica que este agente emite). */
export function paraHeader(t: Traceparent): string {
  return `${VERSAO_SUPORTADA}-${t.traceId}-${t.parentId}-${t.flags}`;
}

function hexAleatorioNaoZero(bytes: number): string {
  for (;;) {
    const hex = randomBytes(bytes).toString('hex');
    if (!/^0+$/.test(hex)) return hex;
  }
}

/**
 * traceparent para um request MCP filho: mesmo trace-id e flags do pai,
 * span-id novo (aleatorio, criptografico). Retorna o header pronto.
 */
export function filhoDe(pai: Traceparent): string {
  return paraHeader({ versao: VERSAO_SUPORTADA, traceId: pai.traceId, parentId: hexAleatorioNaoZero(8), flags: pai.flags });
}

/** Trace novo (sampled), para quando o cliente A2A nao mandou traceparent e o chamador quer um. */
export function novoTraceparent(): Traceparent {
  return {
    versao: VERSAO_SUPORTADA,
    traceId: hexAleatorioNaoZero(16),
    parentId: hexAleatorioNaoZero(8),
    flags: '01',
  };
}

// ---------------------------------------------------------------------------
// Log

export type CamposLog = Readonly<Record<string, string | number | undefined>>;

/** Logger de uma linha (evento + campos), injetado nos modulos; padrao: `logAgente`. */
export type FuncaoLog = (evento: string, campos?: CamposLog) => void;

/**
 * Chaves cujo valor nunca vai para o log. O `requestState` e opaco e carrega o
 * estado selado da reserva: NUNCA passe um requestState para `logAgente`.
 * Se alguem passar mesmo assim (qualquer grafia: requestState, request_state,
 * request-state...), o valor e trocado por `[omitido]`.
 */
const CHAVE_PROIBIDA = /^request[-_]?state$/i;
const OMITIDO = '[omitido]';

function formatarValor(valor: string | number): string {
  const texto = String(valor);
  return texto === '' || /[\s"=\\]/.test(texto) ? JSON.stringify(texto) : texto;
}

/** Monta a linha `[agente] <evento> k=v ...` (sem quebra de linha no fim). */
export function formatarLinhaLog(evento: string, campos: CamposLog = {}): string {
  const partes = [`[agente] ${evento}`];
  for (const [chave, valor] of Object.entries(campos)) {
    if (valor === undefined) continue;
    partes.push(`${chave}=${CHAVE_PROIBIDA.test(chave) ? OMITIDO : formatarValor(valor)}`);
  }
  return partes.join(' ');
}

/** Escreve uma linha de log (stderr por padrao). Nunca passe um requestState em `campos`. */
export function logAgente(
  evento: string,
  campos: CamposLog = {},
  escrever: (linha: string) => void = (linha) => {
    process.stderr.write(linha);
  },
): void {
  escrever(`${formatarLinhaLog(evento, campos)}\n`);
}
