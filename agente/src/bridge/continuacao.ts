/**
 * Continuacao de uma Task em TASK_STATE_INPUT_REQUIRED (`escolha=<id>` ou `escolha=recusar`).
 *
 * - Escolha fora das alternativas (ou qualquer texto que nao seja escolha): a Task
 *   continua pausada e repete exatamente a mesma linha `alternativas: ...`, sem
 *   chamar o MCP (o enum e conhecido; a validacao de dominio continua no servidor).
 * - Escolha valida: retry MRTR (retomarTool) com os argumentos originais, a mesma
 *   chave, `accept` + `content.sala` e o requestState ecoado sem modificacao.
 * - `recusar`: retry com `decline` -> CANCELED.
 * - MCP fora do ar no retry (ErroMcp de transporte: fetch falhou, conexao recusada,
 *   timeout): o `pendente` e devolvido intacto e a Task volta a INPUT_REQUIRED com a
 *   mesma linha `alternativas: ...`; o cliente so precisa reenviar a escolha. O
 *   requestState continua valido (TTL) e o servidor aceita o mesmo retry de novo.
 *   Erro de protocolo JSON-RPC (ex.: -32602 requestState expirado/adulterado) ou
 *   resposta malformada -> FAILED. Nada de retry automatico.
 *
 * Concorrencia: o `pendente` e reivindicado (lido e apagado) e a Task vai para
 * WORKING de forma sincrona, antes do primeiro await. Uma segunda continuacao
 * concorrente encontra a Task em WORKING e e recusada pelo roteador.
 *
 * History: cada pausa registra no maximo LIMITE_REPETICOES_NO_HISTORICO trocas
 * repetidas (escolha invalida ou MCP fora do ar); as seguintes so atualizam o
 * status.message, para o history nao crescer sem limite.
 */
import { ErroMcp, type RespostaElicitation } from '../mcp/contrato.js';
import type { Comando } from '../parser/pedido.js';
import type { Mensagem } from '../task/contrato.js';
import {
  LIMITE_REPETICOES_NO_HISTORICO,
  registrarMensagem,
  transitar,
  type Pendente,
  type RegistroTarefa,
} from '../task/registro.js';
import { aplicarResultado, ctxMcp, falharPorErro, MENSAGENS, mensagemAgente, type DepsPonte } from './comum.js';

/**
 * Reanuncia a pausa (mesmo `pendente`, mesma linha `alternativas: ...`), vindo de
 * INPUT_REQUIRED (escolha invalida) ou de WORKING (MCP fora do ar). A troca (mensagem
 * do usuario + pausa) so entra no history ate o limite por pausa.
 */
function reanunciarPausa(reg: RegistroTarefa, pendente: Pendente, mensagemUsuario: Mensagem, deps: DepsPonte): void {
  const repeticoes = (reg.repeticoesPausa ?? 0) + 1;
  reg.repeticoesPausa = repeticoes;
  const noHistorico = repeticoes <= LIMITE_REPETICOES_NO_HISTORICO;
  if (noHistorico) registrarMensagem(reg, mensagemUsuario);
  reg.pendente = pendente;
  transitar(reg, 'TASK_STATE_INPUT_REQUIRED', mensagemAgente(reg, MENSAGENS.alternativas(pendente.alternativas), deps), {
    noHistorico,
  });
}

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

  let resposta: RespostaElicitation;
  if (comando.tipo === 'recusar') {
    resposta = { action: 'decline' };
  } else if (comando.tipo === 'escolha' && pendente.alternativas.includes(comando.sala)) {
    resposta = { action: 'accept', content: { sala: comando.sala } };
  } else {
    // Fica pausada, mesma lista, mesmo pendente; nenhuma chamada MCP.
    reanunciarPausa(reg, pendente, mensagemUsuario, deps);
    deps.log('tarefa.escolha_invalida', { task: reg.id });
    return;
  }

  registrarMensagem(reg, mensagemUsuario);
  // Reivindica o pendente antes do primeiro await.
  delete reg.pendente;
  transitar(reg, 'TASK_STATE_WORKING');
  deps.log('tarefa.estado', { task: reg.id, estado: reg.estado, acao: resposta.action });

  try {
    // A PONTE (volta): escolha A2A -> retry MRTR com inputResponses + requestState ecoado.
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
    if (erro instanceof ErroMcp && erro.transporte && erro.codigo === undefined) {
      // MCP inalcancavel: devolve a pausa intacta; o cliente reenvia a escolha.
      deps.log('mcp.indisponivel', { task: reg.id, erro: erro.message.split(pendente.requestState).join('[omitido]') });
      // A escolha sai do history e volta pelo mesmo caminho da escolha invalida (com limite).
      if (reg.historico.at(-1) === mensagemUsuario) reg.historico.pop();
      reanunciarPausa(reg, pendente, mensagemUsuario, deps);
      deps.log('tarefa.estado', { task: reg.id, estado: reg.estado });
      return;
    }
    // Sem retry automatico: erro de protocolo (ex.: requestState expirado) e terminal.
    falharPorErro(reg, erro, deps, pendente.requestState);
  }
}
