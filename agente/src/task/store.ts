/**
 * Store em memoria das Tasks (sem persistencia: fora de escopo).
 *
 * Limite de memoria: acima de `limite` Tasks (padrao LIMITE_TAREFAS_PADRAO), cada
 * insercao remove Tasks antigas (ordem de criacao) ate voltar ao limite: primeiro as
 * TERMINAIS mais antigas; se nao houver, as PAUSADAS (INPUT_REQUIRED) mais antigas, que
 * de outro modo ficariam para sempre (o requestState expira em 15 min, mas a Task nao).
 * Sem esse segundo passo, pedidos repetidos em conflito criariam Tasks pausadas sem
 * limite. Task em WORKING (com chamada MCP em andamento) nunca e removida; elas sao
 * limitadas pela concorrencia de requests. Uma Task removida passa a responder taskNotFound.
 */
import { ehTerminal, type RegistroTarefa } from './registro.js';

export const LIMITE_TAREFAS_PADRAO = 10_000;

export interface StoreTarefas {
  existe(id: string): boolean;
  obter(id: string): RegistroTarefa | undefined;
  /** Lanca se o id ja existe. Pode remover Tasks terminais ou pausadas antigas (ver limite). */
  inserir(reg: RegistroTarefa): void;
}

export function criarStoreTarefas(opcoes: { limite?: number } = {}): StoreTarefas {
  const limite = opcoes.limite ?? LIMITE_TAREFAS_PADRAO;
  // Map preserva a ordem de insercao: a iteracao vai da Task mais antiga para a mais nova.
  const tarefas = new Map<string, RegistroTarefa>();

  function despejar(removivel: (reg: RegistroTarefa) => boolean): void {
    for (const [id, reg] of tarefas) {
      if (tarefas.size <= limite) return;
      if (removivel(reg)) tarefas.delete(id);
    }
  }

  return {
    existe: (id) => tarefas.has(id),
    obter: (id) => tarefas.get(id),
    inserir(reg) {
      if (tarefas.has(reg.id)) throw new Error(`Task duplicada: ${reg.id}`);
      tarefas.set(reg.id, reg);
      if (tarefas.size > limite) despejar((r) => ehTerminal(r.estado));
      if (tarefas.size > limite) despejar((r) => r.estado === 'TASK_STATE_INPUT_REQUIRED');
    },
  };
}
