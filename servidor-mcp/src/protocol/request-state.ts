/**
 * Codec oficial do SDK para o requestState do MRTR (HMAC-SHA256 + TTL + bind ao metodo).
 * Criado no boot a partir de REQUEST_STATE_SECRET; a chave nunca e logada.
 *
 * O SDK sela `{p, exp, b}` com o relogio real (Date.now). Por cima disso, o payload
 * carrega a propria expiracao calculada com um relogio injetavel (`agora`), conferida
 * depois do HMAC. Em producao os dois relogios sao o mesmo; nos testes o relogio
 * injetado permite provar a expiracao sem esperar 15 minutos.
 */
import { createRequestStateCodec, type RequestStateCodec, type ServerContext } from '@modelcontextprotocol/server';

/** 15 minutos: cobre uma execucao inteira do validador (estado da 13 reusado na 17 e na 19). */
export const TTL_REQUEST_STATE_SEGUNDOS = 15 * 60;
/** Faixa exigida pelo desafio: de 5 a 30 minutos. */
export const TTL_MINIMO_SEGUNDOS = 5 * 60;
export const TTL_MAXIMO_SEGUNDOS = 30 * 60;

export interface OpcoesCodec {
  /** TTL em segundos, entre 300 e 1800. Padrao: 900. */
  readonly ttlSegundos?: number;
  /** Relogio em milissegundos (padrao: Date.now). So os testes trocam. */
  readonly agora?: () => number;
}

/**
 * Codec do SDK + prazo absoluto opcional no mint. A pausa MRTR inteira vale no maximo um
 * TTL contado do PRIMEIRO conflito: um estado reemitido (escolha invalida, sala ocupada no
 * meio tempo) leva o mesmo prazo, em vez de ganhar mais 15 minutos a cada nova pergunta.
 */
export interface CodecRequestState<T = unknown> extends RequestStateCodec<T> {
  /** `expiraEm` (unix, segundos): o estado expira no menor entre ele e agora + TTL. */
  mint(payload: T, ctx?: ServerContext, expiraEm?: number): Promise<string>;
  /** Prazo (unix, segundos) de um estado mintado agora: agora + TTL. */
  novoPrazo(): number;
}

interface Envelope<T> {
  readonly dados: T;
  /** Expiracao (unix, segundos) pelo relogio injetado. Coberta pelo HMAC. */
  readonly expira: number;
}

const SEGMENTO_BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * Exige `v1.<corpo>.<mac>` com cada segmento em base64url canonico (alfabeto URL-safe,
 * sem padding, sem espaco, bits de sobra zerados). O decoder do SDK usa `atob`, que
 * ignora os 2 bits baixos do ultimo caractere do MAC de 32 bytes (43 caracteres), aceita
 * `+`, `/`, `=` e espacos: sem esta checagem, o mesmo MAC tem varias grafias validas.
 * O corpo ja e coberto pelo HMAC como string, mas a regra vale para os dois segmentos.
 */
function codificacaoCanonica(state: string): boolean {
  const partes = state.split('.');
  if (partes.length !== 3 || partes[0] !== 'v1') return false;
  return partes.slice(1).every(
    (seg) => SEGMENTO_BASE64URL.test(seg) && Buffer.from(seg, 'base64url').toString('base64url') === seg,
  );
}

export function criarCodecRequestState<T = unknown>(chave: Uint8Array, opcoes: OpcoesCodec = {}): CodecRequestState<T> {
  const ttl = opcoes.ttlSegundos ?? TTL_REQUEST_STATE_SEGUNDOS;
  if (!Number.isInteger(ttl) || ttl < TTL_MINIMO_SEGUNDOS || ttl > TTL_MAXIMO_SEGUNDOS) {
    throw new RangeError(`TTL do requestState fora da faixa ${TTL_MINIMO_SEGUNDOS}-${TTL_MAXIMO_SEGUNDOS}s: ${ttl}`);
  }
  const agora = opcoes.agora ?? Date.now;
  const segundos = (): number => Math.floor(agora() / 1000);

  const base = createRequestStateCodec<Envelope<T>>({
    key: chave,
    ttlSeconds: ttl,
    // Estado mintado em tools/call so vale em tools/call.
    bind: (ctx) => ctx.mcpReq.method,
  });

  return {
    mint(payload: T, ctx?: ServerContext, expiraEm?: number): Promise<string> {
      const padrao = segundos() + ttl;
      return base.mint({ dados: payload, expira: expiraEm === undefined ? padrao : Math.min(expiraEm, padrao) }, ctx);
    },
    novoPrazo: () => segundos() + ttl,
    async verify(state: string, ctx: ServerContext): Promise<T> {
      // Falhas sao opacas ('malformed' | 'mac' | 'expired' | 'bind'); o SDK as traduz em -32602.
      if (!codificacaoCanonica(state)) throw new Error('malformed');
      const envelope = await base.verify(state, ctx);
      if (typeof envelope.expira !== 'number' || envelope.expira < segundos()) throw new Error('expired');
      return envelope.dados;
    },
  };
}
