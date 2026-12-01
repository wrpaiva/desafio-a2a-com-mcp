/** Store em memoria das Tasks (sem persistencia: fora de escopo). */
import type { RegistroTarefa } from './registro.js';

export interface StoreTarefas {
  existe(id: string): boolean;
  obter(id: string): RegistroTarefa | undefined;
  /** Lanca se o id ja existe. */
  inserir(reg: RegistroTarefa): void;
}

export function criarStoreTarefas(): StoreTarefas {
  const tarefas = new Map<string, RegistroTarefa>();
  return {
    existe: (id) => tarefas.has(id),
    obter: (id) => tarefas.get(id),
    inserir(reg) {
      if (tarefas.has(reg.id)) throw new Error(`Task duplicada: ${reg.id}`);
      tarefas.set(reg.id, reg);
    },
  };
}
