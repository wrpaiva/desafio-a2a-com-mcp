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
 * `naoEnviado` so com prova de que o tools/call nao chegou ao servidor (provaDeNaoEnvio, antesDoEnvio);
 * so sem codigo JSON-RPC (ProtocolError) e sem `definitivo` o chamador pode reenviar o requestState.
 */
import {
  Client,
  ProtocolError,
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

/**
 * Codigos de erro do sistema (Node/undici) que provam que a conexao TCP nem foi
 * estabelecida, logo nenhum byte do request saiu, mas SO junto com o syscall da fase de
 * conexao no mesmo objeto de erro: ECONNREFUSED/EHOSTUNREACH/ENETUNREACH tambem podem
 * chegar num socket ja aberto (ex.: ICMP inalcancavel reportado no `read`), e ai o request
 * pode ter saido. ECONNRESET, EPIPE, ETIMEDOUT, UND_ERR_SOCKET etc. NAO entram.
 */
const SYSCALL_SEM_CONEXAO: ReadonlyMap<string, string> = new Map([
  ['ECONNREFUSED', 'connect'],
  ['EHOSTUNREACH', 'connect'],
  ['ENETUNREACH', 'connect'],
  ['ENOTFOUND', 'getaddrinfo'],
  ['EAI_AGAIN', 'getaddrinfo'],
]);

/**
 * Classificador conservador: true so com PROVA de que o request nao chegou ao servidor.
 * Verificado contra o SDK 2.4.0 e o fetch do Node (undici, Node 25):
 * - `TypeError: fetch failed` cuja cadeia `cause` traz um erro com codigo E syscall de
 *   SYSCALL_SEM_CONEXAO (porta fechada: `ECONNREFUSED`/`connect`; DNS: `ENOTFOUND`/`getaddrinfo`);
 * - AggregateError do happy eyeballs (host com IPv6 e IPv4): o agregado traz `code` mas nao
 *   `syscall`; decide pelos internos, e todas as tentativas precisam provar nao envio;
 * - SdkError `NOT_CONNECTED` ou o `Error('Not connected')` que `Protocol.request` rejeita
 *   antes de chamar `transport.send` quando nao ha transporte.
 * Todo o resto e ambiguo: `REQUEST_TIMEOUT` e `CONNECTION_CLOSED` (o request ja saiu),
 * `CLIENT_HTTP_NOT_IMPLEMENTED` (o SDK lanca isso para QUALQUER status nao-OK, inclusive
 * 5xx depois de o servidor ter processado), `CLIENT_HTTP_UNEXPECTED_CONTENT`, JSON quebrado,
 * `fetch failed` por socket fechado/resetado etc. Exportado para os testes.
 */
export function provaDeNaoEnvio(erro: unknown, profundidade = 0): boolean {
  if (profundidade > 5 || !(erro instanceof Error)) return false;
  const { code: codigo, syscall } = erro as { code?: unknown; syscall?: unknown };
  if (erro instanceof AggregateError) {
    const internos: unknown[] = erro.errors;
    return internos.length > 0 && internos.every((e) => provaDeNaoEnvio(e, profundidade + 1));
  }
  if (typeof codigo === 'string' && SYSCALL_SEM_CONEXAO.has(codigo)) return SYSCALL_SEM_CONEXAO.get(codigo) === syscall;
  if (codigo === 'NOT_CONNECTED') return true;
  if (codigo === undefined && erro.constructor === Error && erro.message === 'Not connected') return true;
  return provaDeNaoEnvio(erro.cause, profundidade + 1);
}

/** Converte qualquer falha do SDK/transporte em ErroMcp, sem vazar o requestState. */
function paraErroMcp(erro: unknown, contexto: string, ocultar?: string): ErroMcp {
  if (erro instanceof ErroMcp) return erro;
  const bruto = erro instanceof Error ? erro.message : String(erro);
  const mensagem = ocultar ? bruto.split(ocultar).join('[requestState]') : bruto;
  // Codigo JSON-RPC so de erro de protocolo do SDK (resposta de erro do servidor); DOMException etc. nao.
  if (erro instanceof ProtocolError && Number.isInteger(erro.code)) return new ErroMcp(mensagem, erro.code);
  return new ErroMcp(`Falha MCP em ${contexto}: ${mensagem}`, undefined, provaDeNaoEnvio(erro));
}

/**
 * Falha antes de o tools/call ser escrito (conexao/probe `server/discover`, tools/list da
 * descoberta implicita): o tools/call nao foi enviado, qualquer que seja o erro. Erro de
 * protocolo (ex.: -32603 no tools/list) mantem o codigo e tambem sai com `naoEnviado`.
 */
function antesDoEnvio(erro: unknown, contexto: string): ErroMcp {
  const e = paraErroMcp(erro, contexto);
  return e.naoEnviado ? e : new ErroMcp(e.message, e.codigo, true, e.definitivo);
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
    let anunciadas: ReadonlySet<string>;
    let c: Client;
    try {
      // Descoberta implicita: Tasks concorrentes dividem um so tools/list, com o traceparent de quem o disparou.
      anunciadas = await garantirDescoberta(ctx);
      c = await cliente();
    } catch (erro) {
      throw antesDoEnvio(erro, `tools/call ${params.name}`);
    }
    if (!anunciadas.has(params.name)) {
      // Nada enviado, mas reenviar nao adianta: definitivo (ver ErroMcp).
      throw new ErroMcp(`Tool ${params.name} nao anunciada pelo servidor MCP em tools/list`, undefined, true, true);
    }
    let resultado: unknown;
    try {
      resultado = await c.request({ method: 'tools/call', params }, { ...opcoesRequest, allowInputRequired: true });
    } catch (erro) {
      throw paraErroMcp(erro, `tools/call ${params.name}`, ocultar);
    }
    // Resposta fora do formato: o servidor pode ter processado -> ErroMcp ambiguo (naoEnviado false).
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
