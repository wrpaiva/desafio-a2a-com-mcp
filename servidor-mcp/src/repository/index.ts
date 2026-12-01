/**
 * Repositorio da Central de Salas: le dados/ do disco uma vez e guarda as reservas em memoria.
 *
 * Nada e gravado de volta em disco. Cada chamada de carregarRepositorio cria um estado novo.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Reserva, Sala } from '../domain/contrato.js';

/** dados/ na raiz do repositorio. Vale para src/repository (vitest) e dist/repository (node). */
export const DADOS_DIR_PADRAO = fileURLToPath(new URL('../../../dados', import.meta.url));

export type NovaReserva = Omit<Reserva, 'id'>;

export interface RepositorioSalas {
  salas(): readonly Sala[];
  reservas(): readonly Reserva[];
  /** Atribui o proximo id (res-0003, res-0004, ...) e guarda em memoria. */
  adicionar(nova: NovaReserva): Reserva;
  /** Conteudo integral e original de politica-de-uso.md. */
  politicaTexto(): string;
}

export interface OpcoesRepositorio {
  readonly dadosDir?: string;
}

const PADRAO_ID = /^res-(\d+)$/;

export function proximoIdReserva(ids: readonly string[]): string {
  let maior = 0;
  for (const id of ids) {
    const m = PADRAO_ID.exec(id);
    if (m?.[1] !== undefined) maior = Math.max(maior, Number(m[1]));
  }
  return `res-${String(maior + 1).padStart(4, '0')}`;
}

/** Extrai `<valor>` da primeira linha `versao: <valor>`. */
export function lerVersaoPolitica(texto: string): string | undefined {
  const primeira = texto.split(/\r?\n/, 1)[0] ?? '';
  const m = /^versao:\s*(\S.*?)\s*$/.exec(primeira);
  return m?.[1];
}

function lerJson(caminho: string): unknown {
  return JSON.parse(readFileSync(caminho, 'utf8')) as unknown;
}

function congelarSala(s: Sala): Sala {
  return Object.freeze({ id: s.id, nome: s.nome, capacidade: s.capacidade, recursos: Object.freeze([...s.recursos]) });
}

function congelarReserva(r: Reserva): Reserva {
  return Object.freeze({ id: r.id, sala: r.sala, inicio: r.inicio, fim: r.fim, responsavel: r.responsavel });
}

export function carregarRepositorio(opts: OpcoesRepositorio = {}): RepositorioSalas {
  const dir = opts.dadosDir ?? DADOS_DIR_PADRAO;
  const salas = Object.freeze((lerJson(`${dir}/salas.json`) as Sala[]).map(congelarSala));
  const reservas: Reserva[] = (lerJson(`${dir}/reservas.json`) as Reserva[]).map(congelarReserva);
  const politica = readFileSync(`${dir}/politica-de-uso.md`, 'utf8');
  if (lerVersaoPolitica(politica) === undefined) {
    throw new Error(`politica-de-uso.md sem "versao: <valor>" na primeira linha (${dir})`);
  }

  return {
    salas: () => salas,
    reservas: () => [...reservas],
    adicionar(nova) {
      const reserva = congelarReserva({ id: proximoIdReserva(reservas.map((r) => r.id)), ...nova });
      reservas.push(reserva);
      return reserva;
    },
    politicaTexto: () => politica,
  };
}
