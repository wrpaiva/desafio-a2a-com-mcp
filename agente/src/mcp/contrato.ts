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
 * - protocolo JSON-RPC (`codigo` numerico): o servidor recebeu e respondeu com erro. So os
 *   codigos de CODIGOS_PRE_EXECUCAO (ex.: -32602 requestState expirado/adulterado, -32021)
 *   provam que nada foi executado; os demais (ex.: -32603) sao ambiguos;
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

/**
 * Codigos JSON-RPC que o SDK do servidor (`@modelcontextprotocol/server` 2.4.0) emite ANTES de
 * invocar o handler da tool: com eles o servidor recusou o request e nada foi reservado.
 * Verificado em node_modules/@modelcontextprotocol/server/dist (src-* = core, mcp-* = Server/McpServer):
 * - -32700 parse error: corpo ilegivel/JSON invalido (index.mjs, createMcpHandler);
 * - -32600 invalid request: corpo que nao e request JSON-RPC, batch (src-*, degrau `jsonrpc-shape`);
 * - -32601 method not found: metodo fora do registro (src-*, Protocol._onrequest);
 * - -32602 invalid params: `_meta` ausente/malformado (src-*, degrau `envelope`, HTTP 400),
 *   params invalidos (Server._wrapHandler, antes do handler), requestState invalido/expirado
 *   (_invokeInputRequiredCapableHandler/_verifyRequestState), tool inexistente (McpServer);
 * - -32020 header mismatch: headers x corpo (src-*, degraus `era-classification` e
 *   `standard-header-validation`, pre-dispatch);
 * - -32021 capability ausente: pre-dispatch (index.mjs) ou depois de o handler devolver
 *   `input_required`; no MRTR isso significa que a operacao nao foi concluida (o servidor
 *   pede input antes de reservar), entao nada foi reservado;
 * - -32022 versao de protocolo nao suportada (degrau `era-classification`, Protocol._onrequest).
 *
 * Conflito do -32602: o mesmo codigo sai DEPOIS do handler quando o resultado da tool nao
 * passa no schema de fio de tools/call (Server._wrapHandler, `Invalid tools/call result: ...`).
 * A falha de `outputSchema` do McpServer NAO e erro JSON-RPC: e capturada e vira resultado
 * `isError`. Decisao conservadora: -32602 continua "recusado antes" (requestState expirado
 * precisa da mensagem generica), exceto a mensagem pos-handler, que e tratada como ambigua.
 *
 * Fora do conjunto (ambiguos): -32603 (erro interno: o SDK o emite tambem depois do handler,
 * ex.: falha ao codificar o resultado ou excecao sem codigo) e qualquer codigo do servidor,
 * inclusive -32000 (usado pelo SDK em 413/415, mas tambem livre para a aplicacao).
 */
export const CODIGOS_PRE_EXECUCAO: ReadonlySet<number> = new Set([-32700, -32600, -32601, -32602, -32020, -32021, -32022]);

/** Prefixo do -32602 que o SDK emite DEPOIS do handler (resultado fora do schema de fio). */
const PREFIXO_RESULTADO_INVALIDO = 'Invalid tools/call result';

/**
 * true so para ErroMcp de protocolo que prova recusa antes da execucao da tool (nada foi
 * reservado); qualquer outro codigo numerico e ambiguo. Sem codigo: false (ver `naoEnviado`).
 */
export function recusadoAntesDaExecucao(erro: unknown): boolean {
  if (!(erro instanceof ErroMcp) || erro.codigo === undefined) return false;
  if (!CODIGOS_PRE_EXECUCAO.has(erro.codigo)) return false;
  return !(erro.codigo === -32602 && erro.message.includes(PREFIXO_RESULTADO_INVALIDO));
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
