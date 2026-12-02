/**
 * Cliente MCP do agente contra um endpoint MCP falso (node:http em porta efemera):
 * confere o que sai no fio (corpo, headers, _meta) e o mapeamento para o contrato.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { criarClienteMcp, provaDeNaoEnvio } from '../src/mcp/cliente.js';
import { CODIGOS_PRE_EXECUCAO, ErroMcp, recusadoAntesDaExecucao, type ClienteMcp } from '../src/mcp/contrato.js';

type Json = Record<string, any>;

interface Recebido {
  headers: IncomingHttpHeaders;
  body: Json;
}

/**
 * Resposta do falso: `result`, `error` JSON-RPC, derrubar a conexao (depois de ler o corpo),
 * nunca responder, ou uma resposta HTTP crua (status/corpo/content-type arbitrarios).
 */
type Resposta =
  | { result: Json }
  | { error: { code: number; message: string } }
  | 'derrubar'
  | 'pendurar'
  | { http: number; corpo: string; contentType?: string };
type Roteador = (body: Json) => Resposta;

const PROTOCOLO = '2026-07-28';
const TP1 = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
const TP2 = '00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01';
const ARGS = { sala: 'sala-garagem', inicio: '2026-11-03T14:00:00-03:00', fim: '2026-11-03T15:00:00-03:00', responsavel: 'Marty' };
// Opaco e cheio de caracteres que um "re-encode" estragaria.
const ESTADO = 'v1.eyJ+/=_-é "aspas" \\barra\\ 🚀.assinatura==';

const TOOLS = {
  tools: [
    { name: 'listar_salas', inputSchema: { type: 'object' } },
    { name: 'reservar_sala', inputSchema: { type: 'object' } },
  ],
};

function inputRequired(sala: Json, extra: Json = {}): Resposta {
  return {
    result: {
      resultType: 'input_required',
      inputRequests: {
        escolha_de_sala: {
          method: 'elicitation/create',
          params: {
            mode: 'form',
            message: 'Escolha uma alternativa.',
            requestedSchema: { type: 'object', properties: { sala: { type: 'string', ...sala } }, required: ['sala'] },
            ...extra,
          },
        },
      },
      requestState: ESTADO,
    },
  };
}

class McpFalso {
  readonly recebidos: Recebido[] = [];
  rotas: Record<string, Roteador> = {};
  private readonly servidor: Server;

  constructor() {
    this.servidor = createServer((req, res) => {
      let bruto = '';
      req.setEncoding('utf8');
      req.on('data', (d: string) => (bruto += d));
      req.on('end', () => {
        const body = JSON.parse(bruto) as Json;
        this.recebidos.push({ headers: req.headers, body });
        const metodo = body['method'] as string;
        let resposta: Resposta;
        if (metodo === 'server/discover') {
          resposta = { result: { supportedVersions: [PROTOCOLO], capabilities: { tools: {}, resources: {} }, resultType: 'complete' } };
        } else {
          const rota = this.rotas[metodo];
          resposta = rota ? rota(body) : { error: { code: -32601, message: `Method not found: ${metodo}` } };
        }
        if (resposta === 'derrubar') {
          req.socket.destroy();
          return;
        }
        if (resposta === 'pendurar') return;
        if ('http' in resposta) {
          res.writeHead(resposta.http, resposta.contentType === undefined ? {} : { 'content-type': resposta.contentType });
          res.end(resposta.corpo);
          return;
        }
        // Servidores da revisao 2026-07-28 sempre mandam resultType; o SDK cliente exige.
        // tools/list e resources/read sao cacheaveis: ttlMs/cacheScope sao obrigatorios.
        const cache = metodo === 'tools/list' || metodo === 'resources/read' ? { ttlMs: 0, cacheScope: 'private' } : {};
        const envelope = 'result' in resposta ? { result: { resultType: 'complete', ...cache, ...resposta.result } } : resposta;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body['id'], ...envelope }));
      });
    });
  }

  async iniciar(): Promise<URL> {
    await new Promise<void>((r) => this.servidor.listen(0, '127.0.0.1', r));
    const { port } = this.servidor.address() as AddressInfo;
    return new URL(`http://127.0.0.1:${port}/mcp`);
  }

  parar(): Promise<void> {
    this.servidor.closeAllConnections();
    return new Promise((r) => this.servidor.close(() => r()));
  }

  /** Requests de negocio (sem o probe server/discover do connect). */
  get chamadas(): Recebido[] {
    return this.recebidos.filter((r) => r.body['method'] !== 'server/discover');
  }

  metodos(): string[] {
    return this.chamadas.map((r) => r.body['method'] as string);
  }
}

let falso: McpFalso;
let cliente: ClienteMcp;
let url: URL;

beforeEach(async () => {
  falso = new McpFalso();
  falso.rotas['tools/list'] = () => ({ result: TOOLS });
  url = await falso.iniciar();
  cliente = criarClienteMcp({ url, timeoutMs: 5000 });
});

afterEach(async () => {
  await falso.parar();
});

function esperarEnvelope(r: Recebido, metodo: string, nome?: string): void {
  expect(r.body['_meta']).toBeUndefined();
  expect(r.body['params']['_meta']['io.modelcontextprotocol/protocolVersion']).toBe(PROTOCOLO);
  expect(r.body['params']['_meta']['io.modelcontextprotocol/clientCapabilities']).toEqual({ elicitation: { form: {} } });
  expect(r.headers['mcp-protocol-version']).toBe(PROTOCOLO);
  expect(r.headers['mcp-method']).toBe(metodo);
  expect(r.headers['mcp-name']).toBe(nome);
  expect(r.body['method']).toBe(metodo);
}

describe('envelope _meta e headers por request', () => {
  it('cada request leva protocolVersion, clientCapabilities e os headers espelhados', async () => {
    falso.rotas['resources/read'] = () => ({ result: { contents: [{ uri: 'politica://uso', text: 'versao: 2026-11-01\n\n- regra' }] } });
    falso.rotas['tools/call'] = () => ({ result: { content: [{ type: 'text', text: '{}' }], structuredContent: { salas: [] } } });

    await cliente.descobrirTools();
    await cliente.lerVersaoPolitica();
    await cliente.chamarTool('listar_salas', {});

    const [lista, leitura, chamada] = falso.chamadas;
    esperarEnvelope(lista!, 'tools/list');
    esperarEnvelope(leitura!, 'resources/read', 'politica://uso');
    expect(leitura!.body['params']['uri']).toBe('politica://uso');
    esperarEnvelope(chamada!, 'tools/call', 'listar_salas');
    expect(chamada!.body['params']['name']).toBe('listar_salas');
    expect(chamada!.body['params']['arguments']).toEqual({});
  });

  it('traceparent vai em _meta so quando o contexto traz, request a request', async () => {
    falso.rotas['resources/read'] = () => ({ result: { contents: [{ uri: 'politica://uso', text: 'versao: 1' }] } });
    await cliente.descobrirTools({ traceparent: TP1 });
    await cliente.lerVersaoPolitica();
    await cliente.lerVersaoPolitica({ traceparent: TP2 });

    const metas = falso.chamadas.map((r) => r.body['params']['_meta']['traceparent'] as unknown);
    expect(metas).toEqual([TP1, undefined, TP2]);
  });
});

describe('descoberta', () => {
  it('descobrirTools devolve os nomes anunciados', async () => {
    expect(await cliente.descobrirTools()).toEqual(['listar_salas', 'reservar_sala']);
  });

  it('faz tools/list (uma vez) antes do primeiro tools/call, com o traceparent da chamada', async () => {
    falso.rotas['tools/call'] = () => ({ result: { content: [{ type: 'text', text: 'ok' }] } });
    await cliente.chamarTool('listar_salas', {}, { traceparent: TP1 });
    await cliente.chamarTool('listar_salas', {});

    expect(falso.metodos()).toEqual(['tools/list', 'tools/call', 'tools/call']);
    expect(falso.chamadas[0]!.body['params']['_meta']['traceparent']).toBe(TP1);
  });

  it('tool nao anunciada falha com ErroMcp sem enviar tools/call', async () => {
    const erro = await cliente.chamarTool('voar_delorean', {}).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroMcp);
    expect((erro as ErroMcp).message).toContain('voar_delorean');
    // Nada enviado, mas reenviar nao adianta: definitivo (a ponte falha com a mensagem generica).
    expect((erro as ErroMcp).codigo).toBeUndefined();
    expect((erro as ErroMcp).naoEnviado).toBe(true);
    expect((erro as ErroMcp).definitivo).toBe(true);
    expect(falso.metodos()).toEqual(['tools/list']);
  });
});

describe('ciclo MRTR', () => {
  it('input_required com enum vira alternativas na ordem, chave e requestState intactos', async () => {
    falso.rotas['tools/call'] = () => inputRequired({ enum: ['sala-fusca', 'sala-mirante'] });
    const r = await cliente.chamarTool('reservar_sala', ARGS);
    expect(r).toEqual({
      tipo: 'input_required',
      chave: 'escolha_de_sala',
      alternativas: ['sala-fusca', 'sala-mirante'],
      requestState: ESTADO,
    });
  });

  it('input_required com const vira [const]', async () => {
    falso.rotas['tools/call'] = () => inputRequired({ const: 'sala-mirante' });
    const r = await cliente.chamarTool('reservar_sala', ARGS);
    expect(r.tipo === 'input_required' && r.alternativas).toEqual(['sala-mirante']);
  });

  it('retomarTool: id JSON-RPC novo, mesmos argumentos, inputResponses e requestState byte a byte', async () => {
    falso.rotas['tools/call'] = (body) =>
      body['params']['requestState'] === undefined
        ? inputRequired({ enum: ['sala-fusca', 'sala-mirante'] })
        : { result: { content: [{ type: 'text', text: 'reservado' }], structuredContent: { reservado: true, sala: 'sala-mirante' } } };

    const r1 = await cliente.chamarTool('reservar_sala', ARGS, { traceparent: TP1 });
    if (r1.tipo !== 'input_required') throw new Error('esperava input_required');
    const r2 = await cliente.retomarTool(
      'reservar_sala',
      ARGS,
      r1.chave,
      { action: 'accept', content: { sala: 'sala-mirante' } },
      r1.requestState,
      { traceparent: TP2 },
    );
    expect(r2).toEqual({ tipo: 'completo', isError: false, texto: 'reservado', estruturado: { reservado: true, sala: 'sala-mirante' } });

    const [, chamada, retry] = falso.chamadas;
    expect(retry!.body['id']).not.toEqual(chamada!.body['id']);
    esperarEnvelope(retry!, 'tools/call', 'reservar_sala');
    expect(retry!.body['params']).toMatchObject({
      name: 'reservar_sala',
      arguments: ARGS,
      inputResponses: { escolha_de_sala: { action: 'accept', content: { sala: 'sala-mirante' } } },
    });
    expect(retry!.body['params']['requestState']).toBe(ESTADO);
    expect(retry!.body['params']['_meta']['traceparent']).toBe(TP2);
    expect(chamada!.body['params']['inputResponses']).toBeUndefined();
  });

  it('decline vai como { action: "decline" }', async () => {
    falso.rotas['tools/call'] = () => ({ result: { content: [{ type: 'text', text: '{}' }], structuredContent: { reservado: false, motivo: 'recusado' } } });
    await cliente.descobrirTools();
    const r = await cliente.retomarTool('reservar_sala', ARGS, 'k', { action: 'decline' }, ESTADO);
    expect(r).toMatchObject({ tipo: 'completo', isError: false, estruturado: { reservado: false } });
    expect(falso.chamadas[1]!.body['params']['inputResponses']).toEqual({ k: { action: 'decline' } });
  });

  it.each([
    ['duas entradas em inputRequests', (): Resposta => {
      const r = inputRequired({ enum: ['a'] }) as { result: Json };
      r.result['inputRequests']['outra'] = r.result['inputRequests']['escolha_de_sala'];
      return r;
    }],
    ['modo url', () => inputRequired({ enum: ['a'] }, { mode: 'url' })],
    ['sala sem enum nem const', () => inputRequired({})],
    ['sem requestState', (): Resposta => {
      const r = inputRequired({ enum: ['a'] }) as { result: Json };
      delete r.result['requestState'];
      return r;
    }],
  ])('input_required malformado (%s) vira ErroMcp', async (_nome, resposta) => {
    falso.rotas['tools/call'] = resposta;
    await expect(cliente.chamarTool('reservar_sala', ARGS)).rejects.toBeInstanceOf(ErroMcp);
  });
});

describe('resultado completo e erros', () => {
  it('isError true e mapeado com o texto exato', async () => {
    const msg = 'Duracao acima do limite: a politica permite no maximo 2 horas';
    falso.rotas['tools/call'] = () => ({ result: { content: [{ type: 'text', text: msg }], isError: true } });
    expect(await cliente.chamarTool('reservar_sala', ARGS)).toEqual({ tipo: 'completo', isError: true, texto: msg });
  });

  it('isError ausente vira false; blocos text sao concatenados', async () => {
    falso.rotas['tools/call'] = () => ({ result: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } });
    expect(await cliente.chamarTool('listar_salas', {})).toEqual({ tipo: 'completo', isError: false, texto: 'a\nb' });
  });

  it('erro JSON-RPC -32602 vira ErroMcp com codigo, sem ecoar o requestState', async () => {
    falso.rotas['tools/call'] = (body) => ({
      error: { code: -32602, message: `Invalid or expired requestState: ${String(body['params']['requestState'])}` },
    });
    await cliente.descobrirTools();
    const erro = await cliente
      .retomarTool('reservar_sala', ARGS, 'k', { action: 'decline' }, ESTADO)
      .catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroMcp);
    expect((erro as ErroMcp).codigo).toBe(-32602);
    expect((erro as ErroMcp).message).not.toContain(ESTADO);
    expect((erro as ErroMcp).message).toContain('Invalid or expired requestState');
    expect((erro as ErroMcp).naoEnviado).toBe(false);
  });

  it('erro JSON-RPC nao e "nao enviado" (o servidor recebeu e respondeu)', async () => {
    falso.rotas['tools/call'] = () => ({ error: { code: -32603, message: 'interno' } });
    const erro = await cliente.chamarTool('reservar_sala', ARGS).catch((e: unknown) => e);
    expect((erro as ErroMcp).codigo).toBe(-32603);
    expect((erro as ErroMcp).naoEnviado).toBe(false);
  });
  it.each([
    [-32602, 'Invalid or expired requestState', true],
    [-32602, 'Tool reservar_sala not found', true],
    [-32020, 'Bad Request: the request headers and body disagree', true],
    [-32021, 'Cannot request input', true],
    [-32602, 'Invalid tools/call result: content: Required', false],
    [-32603, 'Internal error', false],
    [-32000, 'Server error', false],
    [-32099, 'codigo da aplicacao', false],
  ] as const)('erro JSON-RPC %i (%s) pelo fio: recusado antes da tool = %s', async (code, message, esperado) => {
    falso.rotas['tools/call'] = () => ({ error: { code, message } });
    const erro = await cliente.chamarTool('reservar_sala', ARGS).catch((e: unknown) => e);
    expect((erro as ErroMcp).codigo).toBe(code);
    expect(recusadoAntesDaExecucao(erro)).toBe(esperado);
  });

  it('recusadoAntesDaExecucao: conjunto fechado; sem codigo ou fora de ErroMcp e false', () => {
    expect([...CODIGOS_PRE_EXECUCAO].sort((a, b) => a - b)).toEqual([-32700, -32602, -32601, -32600, -32022, -32021, -32020]);
    expect(recusadoAntesDaExecucao(new ErroMcp('x', undefined, true))).toBe(false);
    expect(recusadoAntesDaExecucao(Object.assign(new Error('x'), { codigo: -32602 }))).toBe(false);
  });

  it('resposta malformada e ambigua (o servidor pode ter processado)', async () => {
    falso.rotas['tools/call'] = () => ({ result: { isError: 'sim', content: [] } });
    const erro = await cliente.chamarTool('reservar_sala', ARGS).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroMcp);
    expect((erro as ErroMcp).naoEnviado).toBe(false);
  });

  it('falha de rede no tools/call vira ErroMcp e nao e repetida', async () => {
    falso.rotas['tools/call'] = () => 'derrubar';
    await expect(cliente.chamarTool('reservar_sala', ARGS)).rejects.toBeInstanceOf(ErroMcp);
    expect(falso.metodos()).toEqual(['tools/list', 'tools/call']);
  });

  it('politica sem a linha versao no inicio vira ErroMcp', async () => {
    falso.rotas['resources/read'] = () => ({ result: { contents: [{ uri: 'politica://uso', text: '# Politica\nversao: 1' }] } });
    await expect(cliente.lerVersaoPolitica()).rejects.toBeInstanceOf(ErroMcp);
  });

  it('servidor fora do ar vira ErroMcp na conexao', async () => {
    await falso.parar();
    const erro = await cliente.descobrirTools().catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroMcp);
    expect((erro as ErroMcp).naoEnviado).toBe(true);
  });
});

/**
 * Classificacao de falhas do tools/call: `naoEnviado` so com PROVA de que o request
 * nunca chegou ao servidor; todo o resto e ambiguo (o servidor pode ter reservado).
 */
describe('falha no tools/call: nao enviado x ambiguo', () => {
  async function retomar(c: ClienteMcp = cliente): Promise<ErroMcp> {
    const erro = await c.retomarTool('reservar_sala', ARGS, 'k', { action: 'accept', content: { sala: 'sala-fusca' } }, ESTADO).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroMcp);
    expect((erro as ErroMcp).codigo).toBeUndefined();
    expect((erro as ErroMcp).message).not.toContain(ESTADO);
    return erro as ErroMcp;
  }

  /**
   * O pool do fetch ainda pode ter o socket keep-alive que o falso acabou de fechar; um
   * request nele falha com `UND_ERR_SOCKET other side closed`, que e (corretamente) ambiguo.
   * Sonda ate o pool descartar o socket e a porta responder ECONNREFUSED.
   */
  async function aguardarRecusa(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      const codigo = await fetch(url, { method: 'POST', body: '{}' }).then(
        () => undefined,
        (e: unknown) => ((e as Error).cause as { code?: string } | undefined)?.code,
      );
      if (codigo === 'ECONNREFUSED') return;
    }
    throw new Error('a porta do falso nao passou a recusar conexoes');
  }

  it('(a) conexao recusada (nada ouvindo): naoEnviado', async () => {
    await cliente.descobrirTools(); // conectado e descoberto; o tools/call e o primeiro a falhar
    await falso.parar();
    await aguardarRecusa();
    expect((await retomar()).naoEnviado).toBe(true);
  });

  it('(a) MCP fora do ar ja na conexao/descoberta implicita do tools/call: naoEnviado', async () => {
    await falso.parar();
    expect((await retomar()).naoEnviado).toBe(true);
    expect(falso.metodos()).toEqual([]);
  });

  it.each([-32603, -32000, -32602])(
    '(a) erro de protocolo %i no tools/list da descoberta implicita: naoEnviado, codigo preservado, sem tools/call',
    async (code) => {
      falso.rotas['tools/list'] = () => ({ error: { code, message: 'falhou' } });
      const erro = await cliente
        .chamarTool('reservar_sala', ARGS)
        .catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroMcp);
      expect((erro as ErroMcp).codigo).toBe(code);
      expect((erro as ErroMcp).naoEnviado).toBe(true);
      expect((erro as ErroMcp).definitivo).toBe(false);
      expect(falso.metodos()).toEqual(['tools/list']);
    },
  );

  it('(b) socket derrubado depois que o servidor recebeu o request: ambiguo', async () => {
    falso.rotas['tools/call'] = () => 'derrubar';
    await cliente.descobrirTools();
    expect((await retomar()).naoEnviado).toBe(false);
    expect(falso.metodos()).toEqual(['tools/list', 'tools/call']); // recebido, sem retry
  });

  it.each([
    ['HTTP 500 com corpo JSON-RPC', { http: 500, corpo: '{"jsonrpc":"2.0","id":2,"error":{"code":-32603,"message":"x"}}', contentType: 'application/json' }],
    ['HTTP 502 vazio', { http: 502, corpo: '' }],
    ['HTTP 200 com content-type inesperado', { http: 200, corpo: 'oi', contentType: 'text/plain' }],
    ['HTTP 200 com JSON quebrado', { http: 200, corpo: '{"jsonrpc":', contentType: 'application/json' }],
  ] as const)('(c) %s: ambiguo', async (_nome, resposta) => {
    falso.rotas['tools/call'] = () => resposta;
    await cliente.descobrirTools();
    expect((await retomar()).naoEnviado).toBe(false);
    expect(falso.metodos()).toEqual(['tools/list', 'tools/call']);
  });

  it('(d) timeout: ambiguo', async () => {
    const rapido = criarClienteMcp({ url, timeoutMs: 300 });
    falso.rotas['tools/call'] = () => 'pendurar';
    await rapido.descobrirTools();
    expect((await retomar(rapido)).naoEnviado).toBe(false);
    expect(falso.metodos()).toEqual(['tools/list', 'tools/call']);
  });

  /** fetch que repassa tudo ao falso, mas faz o tools/call rejeitar com `erro`. */
  function fetchQueFalhaNoToolsCall(erro: unknown): typeof fetch {
    return (entrada, init) => {
      const corpo = typeof init?.body === 'string' ? init.body : '';
      if (corpo.includes('"tools/call"')) return Promise.reject(erro instanceof Error ? erro : new Error(String(erro)));
      return fetch(entrada, init);
    };
  }

  it.each([
    ['DOMException AbortError (code 20)', () => new DOMException('This operation was aborted', 'AbortError')],
    ['Error com code numerico', () => Object.assign(new Error('falha qualquer'), { code: 7 })],
  ])('(e) %s no tools/call: nao e erro JSON-RPC (codigo undefined), ambiguo', async (_nome, criarErro) => {
    const c = criarClienteMcp({ url, fetch: fetchQueFalhaNoToolsCall(criarErro()) });
    await c.descobrirTools();
    const erro = await retomar(c);
    expect(recusadoAntesDaExecucao(erro)).toBe(false);
    expect(erro.naoEnviado).toBe(false);
  });
});

/**
 * Classificador com cadeias sinteticas no formato do fetch do Node (undici): o codigo so
 * prova nao envio junto com o syscall da fase de conexao (`connect`/`getaddrinfo`).
 */
describe('provaDeNaoEnvio: codigo + syscall', () => {
  const sys = (code: string, syscall?: string) =>
    Object.assign(new Error(`${syscall ?? '?'} ${code}`), { code, ...(syscall === undefined ? {} : { syscall }) });
  const fetchFalhou = (cause: unknown) => new TypeError('fetch failed', { cause });
  const agregado = (...internos: (Error & { code?: string })[]) => Object.assign(new AggregateError(internos, ''), { code: internos[0]?.code });

  it.each([
    ['ECONNREFUSED', 'connect'],
    ['EHOSTUNREACH', 'connect'],
    ['ENETUNREACH', 'connect'],
    ['ENOTFOUND', 'getaddrinfo'],
    ['EAI_AGAIN', 'getaddrinfo'],
  ])('%s em %s: nao enviado', (code, syscall) => {
    expect(provaDeNaoEnvio(fetchFalhou(sys(code, syscall)))).toBe(true);
  });

  it.each([
    ['ECONNREFUSED', 'read'],
    ['EHOSTUNREACH', 'read'],
    ['ENETUNREACH', 'write'],
    ['ECONNREFUSED', undefined],
    ['ENOTFOUND', 'connect'],
    ['EAI_AGAIN', undefined],
    ['ECONNRESET', 'read'],
    ['ECONNRESET', 'connect'],
    ['ETIMEDOUT', 'connect'],
  ])('%s em %s: ambiguo', (code, syscall) => {
    expect(provaDeNaoEnvio(fetchFalhou(sys(code, syscall)))).toBe(false);
  });

  it('AggregateError do happy eyeballs (code no agregado, sem syscall): decide pelos internos', () => {
    expect(provaDeNaoEnvio(fetchFalhou(agregado(sys('ECONNREFUSED', 'connect'), sys('ECONNREFUSED', 'connect'))))).toBe(true);
    expect(provaDeNaoEnvio(fetchFalhou(agregado(sys('ECONNREFUSED', 'connect'), sys('ENETUNREACH', 'connect'))))).toBe(true);
    expect(provaDeNaoEnvio(fetchFalhou(agregado(sys('ECONNREFUSED', 'connect'), sys('ECONNREFUSED', 'read'))))).toBe(false);
    expect(provaDeNaoEnvio(fetchFalhou(agregado()))).toBe(false);
  });

  it('SDK sem transporte (NOT_CONNECTED / Not connected): nao enviado; outros erros: ambiguo', () => {
    expect(provaDeNaoEnvio(Object.assign(new Error('x'), { code: 'NOT_CONNECTED' }))).toBe(true);
    expect(provaDeNaoEnvio(new Error('Not connected'))).toBe(true);
    expect(provaDeNaoEnvio(new Error('fetch failed'))).toBe(false);
    expect(provaDeNaoEnvio('ECONNREFUSED')).toBe(false);
  });
});
