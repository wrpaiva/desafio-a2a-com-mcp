/**
 * Contrato do cliente MCP do agente (host MCP por dentro).
 *
 * O agente traduz protocolo, nao dominio: nada aqui conhece regra de sala.
 * O requestState e opaco: recebido como string, guardado e ecoado sem abrir.
 */

/** Contexto de observabilidade de uma chamada MCP. */
export interface ContextoChamada {
  /**
   * traceparent W3C completo a colocar em `_meta.traceparent` deste request
   * (mesmo trace-id da Task, span-id novo). Ausente: nao envia traceparent.
   */
  readonly traceparent?: string;
}

/** Resposta do usuario a elicitation, ja no formato MCP de inputResponses. */
export type RespostaElicitation =
  | { readonly action: 'accept'; readonly content: { readonly sala: string } }
  | { readonly action: 'decline' }
  | { readonly action: 'cancel' };

export type ResultadoTool =
  | {
      readonly tipo: 'completo';
      readonly isError: boolean;
      /** Texto concatenado dos blocos `text` do content (mensagem exata do erro, se isError). */
      readonly texto: string;
      readonly estruturado?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly tipo: 'input_required';
      /** Chave unica de inputRequests, devolvida igual em inputResponses. */
      readonly chave: string;
      /** Opcoes de `requestedSchema.properties.sala` (enum, ou [const]), na ordem recebida; nunca vazia. */
      readonly alternativas: readonly string[];
      /** Opaco. Nunca abrir, interpretar nem expor ao cliente A2A. */
      readonly requestState: string;
    };

/**
 * Erro do lado MCP. Tres familias, e so a segunda permite reenviar o mesmo request:
 * - protocolo JSON-RPC (`codigo` numerico, ex.: -32602 requestState expirado/adulterado,
 *   -32021): o servidor recebeu e respondeu com erro;
 * - nao enviado (`naoEnviado: true`, sem `codigo`): ha PROVA de que o request nunca chegou
 *   ao servidor (conexao recusada, host/rede inalcancavel, DNS, ou falha antes de escrever o
 *   request, ex.: conexao/descoberta). Reenviar e seguro;
 * - ambiguo (`naoEnviado: false`, sem `codigo`): o request pode ter sido processado
 *   (timeout, conexao fechada/resetada depois do envio, HTTP nao-OK incl. 5xx, content-type
 *   inesperado, resposta malformada). O resultado e desconhecido; nao reenviar.
 *
 * `definitivo: true` (sempre com `naoEnviado: true`, sem `codigo`): nada foi enviado, mas
 * reenviar nao adianta (ex.: tool nao anunciada em tools/list). Tratado como erro de
 * protocolo: FAILED com a mensagem generica, inclusive na continuacao (que nao devolve a pausa).
 */
export class ErroMcp extends Error {
  override readonly name = 'ErroMcp';
  constructor(
    message: string,
    readonly codigo?: number,
    readonly naoEnviado = false,
    readonly definitivo = false,
  ) {
    super(message);
  }
}

export interface ClienteMcp {
  /** tools/list. Feito antes do primeiro tools/call do processo; nao ha lista fixa no codigo. */
  descobrirTools(ctx?: ContextoChamada): Promise<readonly string[]>;
  /** resources/read politica://uso e extrai o valor da primeira linha `versao: <valor>`. */
  lerVersaoPolitica(ctx?: ContextoChamada): Promise<string>;
  /** tools/call com id JSON-RPC novo. */
  chamarTool(
    nome: string,
    argumentos: Readonly<Record<string, unknown>>,
    ctx?: ContextoChamada,
  ): Promise<ResultadoTool>;
  /**
   * Retry MRTR: mesmo `nome` e `argumentos` originais, id JSON-RPC NOVO,
   * `inputResponses: { [chave]: resposta }` e `requestState` ecoado sem modificacao.
   */
  retomarTool(
    nome: string,
    argumentos: Readonly<Record<string, unknown>>,
    chave: string,
    resposta: RespostaElicitation,
    requestState: string,
    ctx?: ContextoChamada,
  ): Promise<ResultadoTool>;
}
