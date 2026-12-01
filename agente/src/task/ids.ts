/**
 * Geracao de ids publicos do agente: `<prefixo>-<12 hex>` (forma dos exemplos/wire/08-10).
 * Injetavel para testes deterministas.
 */
import { randomBytes } from 'node:crypto';

export type PrefixoId = 'task' | 'ctx' | 'msg' | 'art';

export type GeradorId = (prefixo: PrefixoId) => string;

/** Padrao: 6 bytes aleatorios criptograficos em hex. */
export const gerarIdAleatorio: GeradorId = (prefixo) => `${prefixo}-${randomBytes(6).toString('hex')}`;

/** Gerador sequencial (`task-000000000001`, ...), por prefixo. Para testes. */
export function gerarIdSequencial(): GeradorId {
  const contadores = new Map<PrefixoId, number>();
  return (prefixo) => {
    const n = (contadores.get(prefixo) ?? 0) + 1;
    contadores.set(prefixo, n);
    return `${prefixo}-${n.toString(16).padStart(12, '0')}`;
  };
}
