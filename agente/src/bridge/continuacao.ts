/**
 * Continuacao de uma Task em TASK_STATE_INPUT_REQUIRED (`escolha=<id>` ou `escolha=recusar`).
 *
 * - Escolha fora das alternativas (ou qualquer texto que nao seja escolha): a Task
 *   continua pausada e repete exatamente a mesma linha `alternativas: ...`, sem
 *   chamar o MCP (o enum e conhecido; a validacao de dominio continua no servidor).
 * - Escolha valida: retry MRTR (retomarTool) com os argumentos originais, a mesma
 *   chave, `accept` + `content.sala` e o requestState ecoado sem modificacao.
 * - `recusar`: retry com `decline` -> CANCELED.
 *
 * Concorrencia: o `pendente` e reivindicado (lido e apagado) e a Task vai para
 * WORKING de forma sincrona, antes do primeiro await. Uma segunda continuacao
 * concorrente encontra a Task em WORKING e e recusada pelo roteador.
 */
import type { RespostaElicitation } from '../mcp/contrato.js';
import type { Comando } from '../parser/pedido.js';
import type { Mensagem } from '../task/contrato.js';
import { registrarMensagem, transitar, type RegistroTarefa } from '../task/registro.js';
import { aplicarResultado, ctxMcp, falharPorErro, MENSAGENS, mensagemAgente, type DepsPonte } from './comum.js';

export async function continuarTarefa(
  reg: RegistroTarefa,
  mensagemUsuario: Mensagem,
  comando: Comando,
  deps: DepsPonte,
): Promise<void> {
  const pendente = reg.pendente;
  if (reg.estado !== 'TASK_STATE_INPUT_REQUIRED' || pendente === undefined) {
    throw new Error(`continuarTarefa: Task ${reg.id} nao esta pausada`);
  }

  registrarMensagem(reg, mensagemUsuario);

  let resposta: RespostaElicitation;
  if (comando.tipo === 'recusar') {
    resposta = { action: 'decline' };
  } else if (comando.tipo === 'escolha' && pendente.alternativas.includes(comando.sala)) {
    resposta = { action: 'accept', content: { sala: comando.sala } };
  } else {
    // Fica pausada, mesma lista, mesmo pendente; nenhuma chamada MCP.
    transitar(reg, 'TASK_STATE_INPUT_REQUIRED', mensagemAgente(reg, MENSAGENS.alternativas(pendente.alternativas), deps));
    deps.log('tarefa.escolha_invalida', { task: reg.id });
    return;
  }

  // Reivindica o pendente antes do primeiro await.
  delete reg.pendente;
  transitar(reg, 'TASK_STATE_WORKING');
  deps.log('tarefa.estado', { task: reg.id, estado: reg.estado, acao: resposta.action });

  try {
    const resultado = await deps.clienteMcp.retomarTool(
      pendente.toolName,
      pendente.argumentos,
      pendente.chave,
      resposta,
      pendente.requestState,
      ctxMcp(reg),
    );
    aplicarResultado(reg, resultado, pendente, resposta.action === 'decline' ? 'recusa' : 'reserva', deps);
  } catch (erro) {
    // Sem retry automatico: o pendente ja foi consumido e FAILED e terminal.
    falharPorErro(reg, erro, deps, pendente.requestState);
  }
}
