/**
 * Store em memoria das Tasks (sem persistencia: fora de escopo).
 *
 * Limite de memoria: acima de `limite` Tasks (padrao LIMITE_TAREFAS_PADRAO), cada
 * insercao remove as Tasks TERMINAIS mais antigas (ordem de criacao) ate voltar ao
 * limite. Task nao terminal (WORKING, INPUT_REQUIRED) nunca e removida: se so houver
 * Tasks vivas, o limite e excedido. Uma Task removida passa a responder taskNotFound.
 */
import { ehTerminal, type RegistroTarefa } from './registro.js';

export const LIMITE_TAREFAS_PADRAO = 10_000;

export interface StoreTarefas {
  existe(id: string): boolean;
  obter(id: string): RegistroTarefa | undefined;
  /** Lanca se o id ja existe. Pode remover Tasks terminais antigas (ver limite). */
  inserir(reg: RegistroTarefa): void;
}

export function criarStoreTarefas(opcoes: { limite?: number } = {}): StoreTarefas {
  const limite = opcoes.limite ?? LIMITE_TAREFAS_PADRAO;
  // Map preserva a ordem de insercao: a iteracao vai da Task mais antiga para a mais nova.
  const tarefas = new Map<string, RegistroTarefa>();

  function despejarTerminaisAntigas(): void {
    for (const [id, reg] of tarefas) {
      if (tarefas.size <= limite) return;
      if (ehTerminal(reg.estado)) tarefas.delete(id);
    }
  }

  return {
    existe: (id) => tarefas.has(id),
    obter: (id) => tarefas.get(id),
    inserir(reg) {
      if (tarefas.has(reg.id)) throw new Error(`Task duplicada: ${reg.id}`);
      tarefas.set(reg.id, reg);
      if (tarefas.size > limite) despejarTerminaisAntigas();
    },
  };
}
