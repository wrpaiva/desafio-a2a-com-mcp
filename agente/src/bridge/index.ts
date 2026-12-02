/**
 * Nucleo do agente: implementa `ServicoAgente` (task/contrato.ts) sobre o
 * store de Tasks e o cliente MCP. A camada A2A importa so `criarServicoAgente`.
 *
 * ## Onde a ponte acontece
 * - Ida (MCP -> A2A): `aplicarResultado` em `bridge/comum.ts`. O resultado
 *   `resultType: "input_required"` de `reservar_sala` vira TASK_STATE_INPUT_REQUIRED
 *   com `alternativas: <id>, <id>`, e o `pendente` (chave, args, requestState) fica
 *   guardado no registro da Task, fora de qualquer resposta A2A.
 * - Volta (A2A -> MCP): `continuarTarefa` em `bridge/continuacao.ts` le a escolha e
 *   chama `retomarTool` em `mcp/cliente.ts`, que reenvia o mesmo `tools/call` (id
 *   JSON-RPC novo) com `inputResponses` na mesma chave e o requestState ecoado.
 * - Aqui ficam so o roteamento (Task nova x continuacao) e a abertura da Task.
 *
 * Decisoes:
 * - contextId: numa Task nova, o `contextId` enviado pelo cliente (string nao
 *   vazia) e reaproveitado, como manda o A2A (agrupa Tasks de uma conversa);
 *   sem ele, o agente gera `ctx-<12 hex>`. Na continuacao, contextId ausente e
 *   aceito (vale o da Task); presente e diferente do da Task -> invalidParams
 *   (-32602), como pede o A2A v1.0, sem tocar na Task nem chamar o MCP.
 * - traceparent: lido do header do request que ABRE a Task e guardado nela;
 *   cada request MCP da Task (resources/read, tools/call, retry) leva
 *   `filhoDe(trace da Task)`: mesmo trace-id, span-id novo. Header ausente ou
 *   invalido: o agente gera um trace proprio por Task (`novoTraceparent`), para
 *   ainda correlacionar a Task no stderr do MCP. Continuacoes reusam o trace da
 *   Task, venha ou nao header nelas.
 * - Comando que nao e `reservar` numa Task nova -> FAILED com mensagem fixa
 *   (`Pedido invalido: <motivo do parser>`), sem chamar o MCP.
 * - Continuacao: taskId desconhecido -> taskNotFound; Task terminal ->
 *   unsupportedOperation; Task em WORKING (continuacao concorrente) ->
 *   unsupportedOperation; INPUT_REQUIRED -> continuarTarefa.
 * - Falha MCP termina a Task em FAILED; nada de retry automatico. Erro de protocolo
 *   ou chamada comprovadamente nao enviada -> mensagem generica; falha ambigua no
 *   tools/call (a reserva pode existir) -> `Resultado da reserva desconhecido`. Na
 *   continuacao (ver continuacao.ts), o retry comprovadamente nao enviado devolve a
 *   Task a INPUT_REQUIRED com o mesmo pendente. `enviarMensagem` so rejeita com ErroA2A.
 * - Memoria: acima de 10.000 o store remove terminais, depois pausadas (WORKING nunca).
 * - A resposta e sempre um DTO novo montado no retorno (snapshot).
 */
import { lerTraceparent, logAgente, novoTraceparent, type FuncaoLog } from '../observability/traceparent.js';
import { ErroMcp, recusadoAntesDaExecucao, type ClienteMcp } from '../mcp/contrato.js';
import { interpretarMensagem, textoDasPartes } from '../parser/pedido.js';
import {
  CODIGOS_A2A,
  ErroA2A,
  type Mensagem,
  type ParamsEnviarMensagem,
  type ParteTexto,
  type ServicoAgente,
  type Tarefa,
} from '../task/contrato.js';
import { gerarIdAleatorio, type GeradorId } from '../task/ids.js';
import { ehTerminal, novoRegistro, paraDto, transitar, type RegistroTarefa } from '../task/registro.js';
import { criarStoreTarefas } from '../task/store.js';
import {
  aplicarResultado,
  ctxMcp,
  falharPorErro,
  MENSAGENS,
  mudarEstado,
  TOOL_RESERVA,
  type DepsPonte,
} from './comum.js';
import { continuarTarefa } from './continuacao.js';

export interface OpcoesServicoAgente {
  readonly clienteMcp: ClienteMcp;
  readonly log?: FuncaoLog;
  readonly gerarId?: GeradorId;
}

function partesDeTexto(parts: readonly unknown[]): ParteTexto[] {
  const saida: ParteTexto[] = [];
  for (const p of parts) {
    if (typeof p === 'object' && p !== null && 'text' in p && typeof p.text === 'string') saida.push({ text: p.text });
  }
  return saida;
}

/** Copia a mensagem do usuario so com os campos publicos (e so partes de texto). */
function mensagemUsuario(m: ParamsEnviarMensagem['message']): Mensagem {
  return {
    messageId: m.messageId,
    role: 'ROLE_USER',
    parts: partesDeTexto(m.parts),
    ...(m.taskId === undefined ? {} : { taskId: m.taskId }),
    ...(m.contextId === undefined ? {} : { contextId: m.contextId }),
  };
}

export function criarServicoAgente(opcoes: OpcoesServicoAgente): ServicoAgente {
  const deps: DepsPonte = {
    clienteMcp: opcoes.clienteMcp,
    log: opcoes.log ?? ((evento, campos) => logAgente(evento, campos)),
    gerarId: opcoes.gerarId ?? gerarIdAleatorio,
  };
  const store = criarStoreTarefas();

  function novoIdTarefa(): string {
    for (;;) {
      const id = deps.gerarId('task');
      if (!store.existe(id)) return id;
    }
  }

  function obterOuFalhar(id: string): RegistroTarefa {
    const reg = store.obter(id);
    if (reg === undefined) throw new ErroA2A(`Task nao encontrada: ${id}`, CODIGOS_A2A.taskNotFound, { taskId: id });
    return reg;
  }

  async function abrirTarefa(params: ParamsEnviarMensagem, traceHeader: string | undefined): Promise<RegistroTarefa> {
    const { message } = params;
    const contextId = typeof message.contextId === 'string' && message.contextId !== '' ? message.contextId : deps.gerarId('ctx');
    const reg = novoRegistro({
      id: novoIdTarefa(),
      contextId,
      traceparent: lerTraceparent(traceHeader) ?? novoTraceparent(),
      mensagemUsuario: mensagemUsuario(message),
    });
    store.inserir(reg);
    deps.log('tarefa.criada', { task: reg.id, contexto: reg.contextId, trace: reg.traceparent.traceId });
    transitar(reg, 'TASK_STATE_WORKING');

    const comando = interpretarMensagem(textoDasPartes(message.parts));
    if (comando.tipo !== 'reservar') {
      const texto = comando.tipo === 'invalido' ? MENSAGENS.pedidoInvalido(comando.motivo) : MENSAGENS.escolhaSemTask;
      mudarEstado(reg, 'TASK_STATE_FAILED', texto, deps);
      return reg;
    }

    const argumentos = {
      sala: comando.sala,
      inicio: comando.inicio,
      fim: comando.fim,
      responsavel: comando.responsavel,
    };
    try {
      reg.politica = await deps.clienteMcp.lerVersaoPolitica(ctxMcp(reg));
    } catch (erro) {
      falharPorErro(reg, erro, deps);
      return reg;
    }
    try {
      const resultado = await deps.clienteMcp.chamarTool(TOOL_RESERVA, argumentos, ctxMcp(reg));
      aplicarResultado(reg, resultado, { toolName: TOOL_RESERVA, argumentos }, 'reserva', deps);
    } catch (erro) {
      if (recusadoAntesDaExecucao(erro) || (erro instanceof ErroMcp && erro.naoEnviado)) {
        // Recusado pelo servidor antes da tool (CODIGOS_PRE_EXECUCAO) ou comprovadamente nao
        // enviado (inclui `definitivo`): nada foi reservado.
        falharPorErro(reg, erro, deps);
      } else {
        // Ambiguo (inclui -32603 e codigos do servidor): a reserva pode existir (mesma regra da continuacao).
        falharPorErro(reg, erro, deps, undefined, MENSAGENS.resultadoDesconhecido, 'mcp.resultado_desconhecido');
      }
    }
    return reg;
  }

  async function continuar(params: ParamsEnviarMensagem, taskId: string): Promise<RegistroTarefa> {
    const reg = obterOuFalhar(taskId);
    const { contextId } = params.message;
    if (typeof contextId === 'string' && contextId !== '' && contextId !== reg.contextId) {
      throw new ErroA2A(`contextId nao corresponde ao da Task ${taskId}`, CODIGOS_A2A.invalidParams, { taskId });
    }
    if (ehTerminal(reg.estado)) {
      throw new ErroA2A(
        `Task ${taskId} esta em estado terminal (${reg.estado}) e nao aceita mensagens`,
        CODIGOS_A2A.unsupportedOperation,
        { taskId, state: reg.estado },
      );
    }
    if (reg.estado !== 'TASK_STATE_INPUT_REQUIRED') {
      throw new ErroA2A(
        `Task ${taskId} ainda esta em processamento (${reg.estado})`,
        CODIGOS_A2A.unsupportedOperation,
        { taskId, state: reg.estado },
      );
    }
    const comando = interpretarMensagem(textoDasPartes(params.message.parts));
    await continuarTarefa(reg, mensagemUsuario(params.message), comando, deps);
    return reg;
  }

  return {
    async enviarMensagem(params, ctx): Promise<Tarefa> {
      const { taskId } = params.message;
      const reg = taskId === undefined ? await abrirTarefa(params, ctx.traceparent) : await continuar(params, taskId);
      return paraDto(reg);
    },
    obterTarefa(id) {
      return paraDto(obterOuFalhar(id));
    },
  };
}
