/**
 * Contrato entre a camada A2A (JSON-RPC, card) e o nucleo do agente (Tasks + ponte MCP).
 *
 * Os tipos publicos abaixo sao a forma exata do A2A v1.0 em exemplos/wire/08-10.
 * Estado interno da Task (ex.: requestState pendente) NUNCA aparece nestes tipos:
 * o nucleo guarda o registro interno separado e devolve sempre um DTO publico novo.
 */

export type EstadoTarefa =
  | 'TASK_STATE_SUBMITTED'
  | 'TASK_STATE_WORKING'
  | 'TASK_STATE_INPUT_REQUIRED'
  | 'TASK_STATE_COMPLETED'
  | 'TASK_STATE_FAILED'
  | 'TASK_STATE_CANCELED';

export const ESTADOS_TERMINAIS: ReadonlySet<EstadoTarefa> = new Set([
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
]);

export interface ParteTexto {
  readonly text: string;
}

export interface Mensagem {
  readonly messageId: string;
  readonly role: 'ROLE_USER' | 'ROLE_AGENT';
  readonly parts: readonly ParteTexto[];
  readonly taskId?: string;
  readonly contextId?: string;
}

export interface Artefato {
  readonly artifactId: string;
  /** "reserva" na conclusao com sucesso. */
  readonly name: string;
  /** Uma parte de texto com o JSON da reserva, incluindo `politica`. */
  readonly parts: readonly ParteTexto[];
}

/** DTO publico da Task, serializado tal qual em `result.task`. */
export interface Tarefa {
  readonly id: string;
  readonly contextId: string;
  readonly status: {
    readonly state: EstadoTarefa;
    /** Mensagem do agente: `alternativas: ...` na pausa, mensagem exata da tool em FAILED. */
    readonly message?: Mensagem;
  };
  readonly history: readonly Mensagem[];
  readonly artifacts: readonly Artefato[];
}

/** Codigos JSON-RPC usados pela camada A2A. */
export const CODIGOS_A2A = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  taskNotFound: -32001,
  /** Usado para SendMessage referenciando Task em estado terminal. */
  unsupportedOperation: -32004,
} as const;

/** Erro que a camada A2A converte em `error` JSON-RPC. `message` nunca carrega dado interno. */
export class ErroA2A extends Error {
  override readonly name = 'ErroA2A';
  constructor(
    message: string,
    readonly codigo: number,
    readonly data?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
  }
}

/** `params` de SendMessage ja validado estruturalmente pela camada A2A. */
export interface ParamsEnviarMensagem {
  readonly message: {
    readonly messageId: string;
    readonly role: 'ROLE_USER';
    readonly parts: readonly unknown[];
    /** Presente: continuacao de uma Task existente. Ausente: Task nova. */
    readonly taskId?: string;
    readonly contextId?: string;
  };
}

export interface ContextoRequisicao {
  /** Valor bruto do header HTTP `traceparent` do request A2A, se veio. */
  readonly traceparent?: string;
}

export interface ServicoAgente {
  /**
   * Abre Task nova (sem taskId) ou continua uma existente. Responde de forma sincrona
   * com a Task ja no estado resultante (COMPLETED, FAILED, INPUT_REQUIRED, CANCELED).
   * Lanca ErroA2A: taskNotFound (taskId desconhecido), unsupportedOperation (Task terminal).
   */
  enviarMensagem(params: ParamsEnviarMensagem, ctx: ContextoRequisicao): Promise<Tarefa>;
  /** Lanca ErroA2A taskNotFound se o id nao existe. */
  obterTarefa(id: string): Tarefa;
}
