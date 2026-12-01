/**
 * Registro interno da Task, maquina de estados e conversao para o DTO publico.
 *
 * O registro guarda coisas que NUNCA saem do agente: o `pendente` (com o
 * requestState opaco do MCP), o traceparent da Task e a versao da politica.
 * `paraDto` monta uma copia nova so com campos publicos, por whitelist
 * explicita (nada de spread do registro), entao campo interno novo nao vaza.
 */
import type { Traceparent } from '../observability/traceparent.js';
import {
  ESTADOS_TERMINAIS,
  type Artefato,
  type EstadoTarefa,
  type Mensagem,
  type ParteTexto,
  type Tarefa,
} from './contrato.js';

/** Estado MRTR pausado de uma Task. Privado: nunca vai para resposta A2A nem log. */
export interface Pendente {
  readonly toolName: string;
  readonly argumentos: Readonly<Record<string, unknown>>;
  /** Chave unica de `inputRequests`, ecoada em `inputResponses`. */
  readonly chave: string;
  /** Opaco: guardado e ecoado byte a byte, nunca aberto. */
  readonly requestState: string;
  /** Na ordem do enum da elicitation. */
  readonly alternativas: readonly string[];
}

export interface RegistroTarefa {
  readonly id: string;
  readonly contextId: string;
  estado: EstadoTarefa;
  mensagemStatus?: Mensagem;
  readonly historico: Mensagem[];
  readonly artefatos: Artefato[];
  /** Trace da Task: do header do request que a abriu, ou gerado pelo agente. */
  readonly traceparent: Traceparent;
  /** Versao de `politica://uso` lida ao abrir a Task (vai no artifact). */
  politica?: string;
  pendente?: Pendente;
  /**
   * Quantas vezes a MESMA pausa ja foi reanunciada sem progresso (escolha invalida ou
   * MCP fora do ar). Acima de LIMITE_REPETICOES_NO_HISTORICO, a troca nao entra mais
   * no history (so o status.message e atualizado): o history nao cresce sem limite.
   * Zera quando um novo `pendente` e guardado.
   */
  repeticoesPausa?: number;
}

/** Trocas repetidas (mensagem do usuario + pausa reanunciada) registradas por pausa. */
export const LIMITE_REPETICOES_NO_HISTORICO = 5;

export class ErroTransicao extends Error {
  override readonly name = 'ErroTransicao';
  constructor(
    readonly de: EstadoTarefa,
    readonly para: EstadoTarefa,
  ) {
    super(`Transicao invalida de ${de} para ${para}`);
  }
}

const TRANSICOES: Readonly<Record<EstadoTarefa, readonly EstadoTarefa[]>> = {
  TASK_STATE_SUBMITTED: ['TASK_STATE_WORKING'],
  TASK_STATE_WORKING: [
    'TASK_STATE_COMPLETED',
    'TASK_STATE_FAILED',
    'TASK_STATE_CANCELED',
    'TASK_STATE_INPUT_REQUIRED',
  ],
  // INPUT_REQUIRED -> INPUT_REQUIRED: escolha invalida, a pausa e reanunciada.
  TASK_STATE_INPUT_REQUIRED: ['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED'],
  TASK_STATE_COMPLETED: [],
  TASK_STATE_FAILED: [],
  TASK_STATE_CANCELED: [],
};

export function transicaoValida(de: EstadoTarefa, para: EstadoTarefa): boolean {
  return TRANSICOES[de].includes(para);
}

export function ehTerminal(estado: EstadoTarefa): boolean {
  return ESTADOS_TERMINAIS.has(estado);
}

export function novoRegistro(dados: {
  id: string;
  contextId: string;
  traceparent: Traceparent;
  mensagemUsuario: Mensagem;
}): RegistroTarefa {
  return {
    id: dados.id,
    contextId: dados.contextId,
    estado: 'TASK_STATE_SUBMITTED',
    historico: [dados.mensagemUsuario],
    artefatos: [],
    traceparent: dados.traceparent,
  };
}

/**
 * Muda o estado (lanca ErroTransicao se nao permitido; terminal e imutavel).
 * Com `mensagem` do agente: vira `status.message` e entra no history (a menos que
 * `noHistorico` seja false). Sem mensagem: `status.message` e limpo.
 */
export function transitar(
  reg: RegistroTarefa,
  para: EstadoTarefa,
  mensagem?: Mensagem,
  opcoes: { noHistorico?: boolean } = {},
): void {
  if (!transicaoValida(reg.estado, para)) throw new ErroTransicao(reg.estado, para);
  reg.estado = para;
  if (mensagem === undefined) {
    delete reg.mensagemStatus;
  } else {
    reg.mensagemStatus = mensagem;
    if (opcoes.noHistorico !== false) reg.historico.push(mensagem);
  }
}

/** Acrescenta mensagem ao history. Lanca se a Task ja e terminal. */
export function registrarMensagem(reg: RegistroTarefa, mensagem: Mensagem): void {
  if (ehTerminal(reg.estado)) throw new ErroTransicao(reg.estado, reg.estado);
  reg.historico.push(mensagem);
}

/** Acrescenta artifact. Lanca se a Task ja e terminal. */
export function registrarArtefato(reg: RegistroTarefa, artefato: Artefato): void {
  if (ehTerminal(reg.estado)) throw new ErroTransicao(reg.estado, reg.estado);
  reg.artefatos.push(artefato);
}

function copiarPartes(parts: readonly ParteTexto[]): ParteTexto[] {
  return parts.map((p) => ({ text: p.text }));
}

export function copiarMensagem(m: Mensagem): Mensagem {
  return {
    messageId: m.messageId,
    role: m.role,
    parts: copiarPartes(m.parts),
    ...(m.taskId === undefined ? {} : { taskId: m.taskId }),
    ...(m.contextId === undefined ? {} : { contextId: m.contextId }),
  };
}

function copiarArtefato(a: Artefato): Artefato {
  return { artifactId: a.artifactId, name: a.name, parts: copiarPartes(a.parts) };
}

/** DTO publico novo (copia profunda, whitelist explicita). Nunca leva `pendente`. */
export function paraDto(reg: RegistroTarefa): Tarefa {
  return {
    id: reg.id,
    contextId: reg.contextId,
    status: {
      state: reg.estado,
      ...(reg.mensagemStatus === undefined ? {} : { message: copiarMensagem(reg.mensagemStatus) }),
    },
    history: reg.historico.map(copiarMensagem),
    artifacts: reg.artefatos.map(copiarArtefato),
  };
}
