/**
 * Cliente MCP do agente sobre o SDK oficial `@modelcontextprotocol/client` (Streamable HTTP).
 *
 * O que o SDK faz sozinho (verificado no fio contra o servidor real):
 * - envelope `_meta` em TODO request: `io.modelcontextprotocol/protocolVersion`,
 *   `io.modelcontextprotocol/clientCapabilities` e `clientInfo`, montado a cada envio a partir
 *   das opcoes do Client (nunca herdado de um request anterior);
 * - headers `MCP-Protocol-Version`, `Mcp-Method` e `Mcp-Name` (tools/call e resources/read);
 * - id JSON-RPC novo a cada `request()`;
 * - preserva o `_meta` passado pelo chamador (usamos para o `traceparent`).
 *
 * O que fica aqui: descoberta preguicosa antes do primeiro tools/call, retry MRTR manual
 * (inputResponses + requestState ecoado), mapeamento para o contrato e erros como ErroMcp.
 * Nenhuma chamada e repetida em falha de rede (nada de retry automatico de tools/call).
 */
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolRequestParams,
  type FetchLike,
  type InputResponses,
} from '@modelcontextprotocol/client';
import {
  ErroMcp,
  type ClienteMcp,
  type ContextoChamada,
  type RespostaElicitation,
  type ResultadoTool,
} from './contrato.js';
import { extrairVersaoPolitica, mapearResultadoTool, nomesDasTools } from './mapeamento.js';

export const VERSAO_PROTOCOLO = '2026-07-28';
export const URI_POLITICA = 'politica://uso';
const INFO_CLIENTE = { name: 'agente-central-de-salas', version: '1.0.0' } as const;

export interface OpcoesClienteMcp {
  /** Endpoint Streamable HTTP do servidor MCP (ex.: http://localhost:7301/mcp). */
  readonly url: URL;
  /** fetch alternativo (testes/instrumentacao). Padrao: fetch global. */
  readonly fetch?: FetchLike;
  /** Timeout por request em ms. Padrao: o do SDK (60 s). */
  readonly timeoutMs?: number;
}

/** Params de tools/call no retry MRTR (o tipo do SDK nao declara os campos do retry manual). */
type ParamsToolsCall = CallToolRequestParams & {
  inputResponses?: InputResponses;
  requestState?: string;
};

function metaDe(ctx: ContextoChamada | undefined): { _meta?: { traceparent: string } } {
  return ctx?.traceparent === undefined ? {} : { _meta: { traceparent: ctx.traceparent } };
}

/** Codigos (string) de SdkError que indicam falha de transporte, nao de protocolo. */
const CODIGOS_SDK_TRANSPORTE: ReadonlySet<string> = new Set([
  'REQUEST_TIMEOUT',
  'CONNECTION_CLOSED',
  'SEND_FAILED',
  'NOT_CONNECTED',
]);

/**
 * Falha de transporte, verificada no fio contra o SDK 2.4.0: `TypeError: fetch failed`
 * (conexao recusada/derrubada), SdkError `REQUEST_TIMEOUT` & cia., SdkHttpError
 * (`CLIENT_HTTP_*`: resposta HTTP sem corpo JSON-RPC, ex.: 502 de um proxy) e
 * qualquer erro cuja `cause` seja uma dessas.
 */
function ehFalhaDeTransporte(erro: unknown, profundidade = 0): boolean {
  if (erro instanceof TypeError) return true;
  const codigo = (erro as { code?: unknown } | null)?.code;
  if (typeof codigo === 'string' && (CODIGOS_SDK_TRANSPORTE.has(codigo) || codigo.startsWith('CLIENT_HTTP_'))) return true;
  // Ex.: na conexao, SdkError ERA_NEGOTIATION_FAILED com `cause: TypeError('fetch failed')`.
  const causa = erro instanceof Error ? erro.cause : undefined;
  return causa !== undefined && profundidade < 3 && ehFalhaDeTransporte(causa, profundidade + 1);
}

/** Converte qualquer falha do SDK/transporte em ErroMcp, sem vazar o requestState. */
function paraErroMcp(erro: unknown, contexto: string, ocultar?: string): ErroMcp {
  if (erro instanceof ErroMcp) return erro;
  const bruto = erro instanceof Error ? erro.message : String(erro);
  const mensagem = ocultar ? bruto.split(ocultar).join('[requestState]') : bruto;
  const codigo = (erro as { code?: unknown } | null)?.code;
  if (typeof codigo === 'number') return new ErroMcp(mensagem, codigo);
  return new ErroMcp(`Falha MCP em ${contexto}: ${mensagem}`, undefined, ehFalhaDeTransporte(erro));
}

export function criarClienteMcp(opcoes: OpcoesClienteMcp): ClienteMcp {
  let conexao: Promise<Client> | undefined;
  let toolsAnunciadas: ReadonlySet<string> | undefined;
  let descoberta: Promise<ReadonlySet<string>> | undefined;
  const opcoesRequest = opcoes.timeoutMs === undefined ? {} : { timeout: opcoes.timeoutMs };

  async function conectar(): Promise<Client> {
    const client = new Client(INFO_CLIENTE, {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: { pin: VERSAO_PROTOCOLO } },
      inputRequired: { autoFulfill: false },
    });
    const transporte = new StreamableHTTPClientTransport(opcoes.url, {
      ...(opcoes.fetch ? { fetch: opcoes.fetch } : {}),
      // Sem reconexao de stream: um request que falhou nao e reenviado.
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    });
    try {
      await client.connect(transporte);
    } catch (erro) {
      await client.close().catch(() => undefined);
      throw erro;
    }
    return client;
  }

  /** Um unico Client vivo; se a conexao (probe server/discover) falhar, a proxima chamada tenta de novo. */
  function cliente(): Promise<Client> {
    conexao ??= conectar().catch((erro: unknown) => {
      conexao = undefined;
      throw paraErroMcp(erro, 'conexao');
    });
    return conexao;
  }

  async function listarTools(ctx?: ContextoChamada): Promise<ReadonlySet<string>> {
    try {
      const c = await cliente();
      const r: unknown = await c.request({ method: 'tools/list', params: { ...metaDe(ctx) } }, opcoesRequest);
      const nomes = new Set(nomesDasTools(r));
      toolsAnunciadas = nomes;
      return nomes;
    } catch (erro) {
      throw paraErroMcp(erro, 'tools/list');
    }
  }

  /** Garante um tools/list neste processo antes do primeiro tools/call (uma vez, preguicoso). */
  function garantirDescoberta(ctx?: ContextoChamada): Promise<ReadonlySet<string>> {
    if (toolsAnunciadas) return Promise.resolve(toolsAnunciadas);
    descoberta ??= listarTools(ctx).finally(() => {
      descoberta = undefined;
    });
    return descoberta;
  }

  async function chamar(
    params: ParamsToolsCall,
    ctx: ContextoChamada | undefined,
    ocultar?: string,
  ): Promise<ResultadoTool> {
    // A descoberta implicita que antecede o primeiro tools/call leva o mesmo traceparent.
    const anunciadas = await garantirDescoberta(ctx);
    if (!anunciadas.has(params.name)) {
      throw new ErroMcp(`Tool ${params.name} nao anunciada pelo servidor MCP em tools/list`);
    }
    let resultado: unknown;
    try {
      const c = await cliente();
      resultado = await c.request({ method: 'tools/call', params }, { ...opcoesRequest, allowInputRequired: true });
    } catch (erro) {
      throw paraErroMcp(erro, `tools/call ${params.name}`, ocultar);
    }
    return mapearResultadoTool(resultado);
  }

  return {
    async descobrirTools(ctx) {
      return [...(await listarTools(ctx))];
    },

    async lerVersaoPolitica(ctx) {
      let r: unknown;
      try {
        const c = await cliente();
        r = await c.request({ method: 'resources/read', params: { uri: URI_POLITICA, ...metaDe(ctx) } }, opcoesRequest);
      } catch (erro) {
        throw paraErroMcp(erro, `resources/read ${URI_POLITICA}`);
      }
      return extrairVersaoPolitica(r, URI_POLITICA);
    },

    chamarTool(nome, argumentos, ctx) {
      return chamar({ name: nome, arguments: { ...argumentos }, ...metaDe(ctx) }, ctx);
    },

    retomarTool(nome, argumentos, chave, resposta: RespostaElicitation, requestState, ctx) {
      return chamar(
        {
          name: nome,
          arguments: { ...argumentos },
          inputResponses: { [chave]: resposta },
          requestState,
          ...metaDe(ctx),
        },
        ctx,
        requestState,
      );
    },
  };
}
