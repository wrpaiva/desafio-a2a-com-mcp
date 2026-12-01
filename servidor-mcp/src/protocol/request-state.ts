/**
 * Codec oficial do SDK para o requestState do MRTR (HMAC-SHA256 + TTL).
 * Criado no boot a partir de REQUEST_STATE_SECRET; a chave nunca e logada.
 * O payload selado (tool, argumentos originais, alternativas) e definido na fase 03.
 */
import { createRequestStateCodec, type RequestStateCodec } from '@modelcontextprotocol/server';

/** 15 minutos: cobre uma execucao inteira do validador (estado da 13 reusado na 17 e na 19). */
export const TTL_REQUEST_STATE_SEGUNDOS = 15 * 60;

export function criarCodecRequestState<T = unknown>(
  chave: Uint8Array,
  ttlSeconds: number = TTL_REQUEST_STATE_SEGUNDOS,
): RequestStateCodec<T> {
  return createRequestStateCodec<T>({
    key: chave,
    ttlSeconds,
    // Estado mintado em tools/call so vale em tools/call.
    bind: (ctx) => ctx.mcpReq.method,
  });
}
