/**
 * Camada A2A (card + JSON-RPC) contra um ServicoAgente falso, em porta efemera.
 */
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { criarAgentCard } from '../src/a2a/card.js';
import {
  criarServidorA2A,
  LIMITE_CORPO_PADRAO,
  LIMITE_ID,
  LIMITE_PARTES,
  LIMITE_TEXTO_MENSAGEM,
} from '../src/a2a/servidor.js';
import type { CamposLog } from '../src/observability/traceparent.js';
import {
  CODIGOS_A2A,
  ErroA2A,
  type ContextoRequisicao,
  type ParamsEnviarMensagem,
  type ServicoAgente,
  type Tarefa,
} from '../src/task/contrato.js';

interface Wire {
  request: { headers?: Record<string, string>; body: Record<string, unknown> };
  response: { httpStatus: number; body: Record<string, unknown> };
}
const wire = (nome: string): Wire =>
  JSON.parse(readFileSync(new URL(`../../exemplos/wire/${nome}`, import.meta.url), 'utf8')) as Wire;

const WIRE_07 = wire('07-a2a-agent-card.json');
const WIRE_08 = wire('08-a2a-send-message.json');
const WIRE_09 = wire('09-a2a-get-task-input-required.json');
const WIRE_10 = wire('10-a2a-send-message-continuacao.json');
const tarefaDe = (w: Wire): Tarefa => (w.response.body['result'] as { task: Tarefa }).task;

/** Fake programavel: grava as chamadas e devolve o que o teste mandar. */
class ServicoFalso implements ServicoAgente {
  envios: { params: ParamsEnviarMensagem; ctx: ContextoRequisicao }[] = [];
  consultas: string[] = [];
  aoEnviar: (p: ParamsEnviarMensagem) => Tarefa | Promise<Tarefa> = () => tarefaDe(WIRE_08);
  aoObter: (id: string) => Tarefa = () => tarefaDe(WIRE_09);

  async enviarMensagem(params: ParamsEnviarMensagem, ctx: ContextoRequisicao): Promise<Tarefa> {
    this.envios.push({ params, ctx });
    return this.aoEnviar(params);
  }
  obterTarefa(id: string): Tarefa {
    this.consultas.push(id);
    return this.aoObter(id);
  }
}

let servidor: Server;
let base: string;
let servico: ServicoFalso;
let logs: { evento: string; campos: CamposLog | undefined }[];

beforeEach(async () => {
  servico = new ServicoFalso();
  logs = [];
  servidor = criarServidorA2A({
    servico,
    card: criarAgentCard('http://127.0.0.1:7300/a2a'),
    log: (evento, campos) => logs.push({ evento, campos }),
    limiteCorpoBytes: 4096,
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});

afterEach(async () => {
  servidor.closeAllConnections();
  await new Promise((r) => servidor.close(r));
});

async function rpc(
  corpo: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown>; bruto: string }> {
  const r = await fetch(`${base}/a2a`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  });
  const bruto = await r.text();
  return { status: r.status, body: JSON.parse(bruto) as Record<string, unknown>, bruto };
}

const enviar = (message: unknown, id: unknown = 'abc123') => ({
  jsonrpc: '2.0',
  id,
  method: 'SendMessage',
  params: { message },
});
const msgValida = { messageId: 'msg-1', role: 'ROLE_USER', parts: [{ text: 'reservar sala=x' }] };
const codigo = (b: Record<string, unknown>) => (b['error'] as { code: number } | undefined)?.code;

describe('Agent Card', () => {
  it('GET /.well-known/agent-card.json devolve 200 com o card identico ao wire 07', async () => {
    const r = await fetch(`${base}/.well-known/agent-card.json`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await r.json()).toEqual(WIRE_07.response.body);
  });

  it('a url da interface vem da configuracao; sem securitySchemes nem requestState', () => {
    const card = criarAgentCard(new URL('https://salas.example/a2a'));
    expect(card.supportedInterfaces).toEqual([
      { url: 'https://salas.example/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
    ]);
    const texto = JSON.stringify(card);
    expect(texto).not.toMatch(/securitySchemes|requestState/i);
    expect({ ...card, supportedInterfaces: null }).toEqual({ ...WIRE_07.response.body, supportedInterfaces: null });
  });
});

describe('SendMessage / GetTask (caminho feliz)', () => {
  it('SendMessage: resposta campo a campo igual ao wire 08 e params repassados ao nucleo', async () => {
    const { status, body } = await rpc(WIRE_08.request.body, WIRE_08.request.headers);
    expect(status).toBe(200);
    expect(body).toEqual(WIRE_08.response.body);
    expect(servico.envios).toHaveLength(1);
    expect(servico.envios[0]?.params).toEqual(WIRE_08.request.body['params']);
  });

  it('GetTask: resposta igual ao wire 09 (result.task) e id repassado', async () => {
    const { status, body } = await rpc(WIRE_09.request.body);
    expect(status).toBe(200);
    expect(body).toEqual(WIRE_09.response.body);
    expect(servico.consultas).toEqual(['task-3f658e57d468']);
  });

  it('continuacao (wire 10): taskId repassado; resposta igual ao wire', async () => {
    servico.aoEnviar = () => tarefaDe(WIRE_10);
    const { body } = await rpc(WIRE_10.request.body);
    expect(body).toEqual(WIRE_10.response.body);
    expect(servico.envios[0]?.params.message.taskId).toBe('task-3f658e57d468');
  });

  it('ecoa id string (como o validador) e nao exige header A2A-Version', async () => {
    const { body } = await rpc(enviar(msgValida, 'a1b2c3d4e5f6'));
    expect(body['id']).toBe('a1b2c3d4e5f6');
    expect(body['result']).toEqual({ task: tarefaDe(WIRE_08) });
  });

  it('repassa o header traceparent em ctx; sem header, ctx vazio', async () => {
    const tp = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    await rpc(enviar(msgValida), { traceparent: tp });
    await rpc(enviar(msgValida));
    expect(servico.envios[0]?.ctx).toEqual({ traceparent: tp });
    expect(servico.envios[1]?.ctx).toEqual({});
  });

  it('so os campos do contrato chegam ao nucleo (extras descartados)', async () => {
    await rpc(enviar({ ...msgValida, contextId: 'ctx-1', kind: 'message', extensions: [] }));
    expect(servico.envios[0]?.params).toEqual({ message: { ...msgValida, contextId: 'ctx-1' } });
  });

  it('loga uma linha por request com method, id, taskId e traceparent', async () => {
    const tp = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    await rpc(WIRE_08.request.body, { traceparent: tp });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.evento).toBe('a2a.request');
    expect(logs[0]?.campos).toMatchObject({ method: 'SendMessage', id: 1, taskId: 'task-3f658e57d468', traceparent: tp });
  });
});

describe('erros JSON-RPC', () => {
  it('-32700 para JSON invalido, com id null', async () => {
    const { status, body } = await rpc('{nao json');
    expect(status).toBe(200);
    expect(body).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  });

  it.each([
    ['sem jsonrpc', { id: 'x', method: 'SendMessage', params: {} }, 'x'],
    ['jsonrpc errado', { jsonrpc: '1.0', id: 7, method: 'GetTask' }, 7],
    ['sem method', { jsonrpc: '2.0', id: 'x' }, 'x'],
    ['method nao string', { jsonrpc: '2.0', id: 'x', method: 3 }, 'x'],
    ['id objeto', { jsonrpc: '2.0', id: { a: 1 }, method: 'GetTask', params: { id: 't' } }, null],
    ['batch', [{ jsonrpc: '2.0', id: 1, method: 'GetTask' }], null],
    ['corpo nao objeto', 42, null],
  ])('-32600 para request invalido (%s)', async (_nome, corpo, id) => {
    const { body } = await rpc(corpo);
    expect(codigo(body)).toBe(CODIGOS_A2A.invalidRequest);
    expect(body['id']).toEqual(id);
  });

  it('-32601 para metodo desconhecido (inclusive SendStreamingMessage)', async () => {
    for (const method of ['CancelTask', 'SendStreamingMessage', 'message/send']) {
      const { body } = await rpc({ jsonrpc: '2.0', id: 'm', method, params: {} });
      expect(codigo(body)).toBe(CODIGOS_A2A.methodNotFound);
      expect(body['id']).toBe('m');
    }
  });

  it.each([
    ['params ausente', undefined],
    ['message ausente', {}],
    ['message nao objeto', { message: 'oi' }],
    ['messageId ausente', { message: { role: 'ROLE_USER', parts: [] } }],
    ['messageId nao string', { message: { ...msgValida, messageId: 1 } }],
    ['role errado', { message: { ...msgValida, role: 'user' } }],
    ['role agente', { message: { ...msgValida, role: 'ROLE_AGENT' } }],
    ['parts nao lista', { message: { ...msgValida, parts: { text: 'x' } } }],
    ['taskId nao string', { message: { ...msgValida, taskId: 5 } }],
    ['contextId nao string', { message: { ...msgValida, contextId: null } }],
  ])('-32602 em SendMessage (%s) sem chamar o nucleo', async (_nome, params) => {
    const { body } = await rpc({ jsonrpc: '2.0', id: 'p', method: 'SendMessage', params });
    expect(codigo(body)).toBe(CODIGOS_A2A.invalidParams);
    expect(body['id']).toBe('p');
    expect(servico.envios).toHaveLength(0);
  });

  it.each([
    ['params ausente', undefined],
    ['id ausente', {}],
    ['id numero', { id: 3 }],
    ['id vazio', { id: '' }],
  ])('-32602 em GetTask (%s)', async (_nome, params) => {
    const { body } = await rpc({ jsonrpc: '2.0', id: 'g', method: 'GetTask', params });
    expect(codigo(body)).toBe(CODIGOS_A2A.invalidParams);
    expect(servico.consultas).toHaveLength(0);
  });

  it('ErroA2A do nucleo vira error com codigo, mensagem e data', async () => {
    servico.aoObter = (id) => {
      throw new ErroA2A(`Task not found: ${id}`, CODIGOS_A2A.taskNotFound, { taskId: id });
    };
    const { body } = await rpc({ jsonrpc: '2.0', id: 'q', method: 'GetTask', params: { id: 'task-x' } });
    expect(body).toEqual({
      jsonrpc: '2.0',
      id: 'q',
      error: { code: -32001, message: 'Task not found: task-x', data: { taskId: 'task-x' } },
    });
  });

  it('SendMessage em Task terminal: -32004 vindo do nucleo', async () => {
    servico.aoEnviar = () => {
      throw new ErroA2A('Task terminal', CODIGOS_A2A.unsupportedOperation);
    };
    const { body } = await rpc(enviar({ ...msgValida, taskId: 'task-1' }));
    expect(body).toEqual({ jsonrpc: '2.0', id: 'abc123', error: { code: -32004, message: 'Task terminal' } });
  });

  it('erro inesperado vira -32603 generico, sem vazar a mensagem interna', async () => {
    const segredo = 'v1.ChSULsegredoInterno requestState=xyz';
    servico.aoEnviar = () => Promise.reject(new Error(segredo));
    const { body, bruto } = await rpc(enviar(msgValida));
    expect(body).toEqual({ jsonrpc: '2.0', id: 'abc123', error: { code: -32603, message: 'Internal error' } });
    expect(bruto).not.toContain('segredo');
    expect(bruto).not.toContain('requestState');
    expect(JSON.stringify(logs)).not.toContain(segredo);
  });

  it('throw sincrono no obterTarefa tambem vira -32603', async () => {
    servico.aoObter = () => {
      throw new TypeError('boom interno');
    };
    const { body, bruto } = await rpc({ jsonrpc: '2.0', id: 1, method: 'GetTask', params: { id: 't' } });
    expect(codigo(body)).toBe(-32603);
    expect(bruto).not.toContain('boom');
  });

  it('corpo acima do limite: 413 com -32600 e o nucleo nao e chamado', async () => {
    const grande = enviar({ ...msgValida, parts: [{ text: 'x'.repeat(10_000) }] });
    const { status, body } = await rpc(grande);
    expect(status).toBe(413);
    expect(codigo(body)).toBe(CODIGOS_A2A.invalidRequest);
    expect(servico.envios).toHaveLength(0);
  });
});

describe('limites de tamanho da mensagem (memoria do agente)', () => {
  it.each([
    ['texto acima do limite', { ...msgValida, parts: [{ text: 'x'.repeat(LIMITE_TEXTO_MENSAGEM + 1) }] }, /texto da mensagem acima de 2048/],
    [
      'soma dos textos acima do limite',
      { ...msgValida, parts: [{ text: 'x'.repeat(1500) }, { text: 'y'.repeat(1500) }] },
      /texto da mensagem acima de 2048/,
    ],
    ['partes demais', { ...msgValida, parts: Array.from({ length: LIMITE_PARTES + 1 }, () => ({ text: '' })) }, /acima de 16 partes/],
    ['messageId longo', { ...msgValida, messageId: 'm'.repeat(LIMITE_ID + 1) }, /messageId acima de 128/],
    ['taskId longo', { ...msgValida, taskId: 't'.repeat(LIMITE_ID + 1) }, /taskId acima de 128/],
    ['contextId longo', { ...msgValida, contextId: 'c'.repeat(LIMITE_ID + 1) }, /contextId acima de 128/],
  ])('%s: -32602 e nada chega ao nucleo', async (_nome, message, motivo) => {
    const { status, body } = await rpc(enviar(message));
    expect(status).toBe(200);
    expect(codigo(body)).toBe(CODIGOS_A2A.invalidParams);
    expect((body['error'] as { message: string }).message).toMatch(motivo);
    expect(servico.envios).toHaveLength(0);
  });

  it('no limite exato passa', async () => {
    const message = {
      ...msgValida,
      messageId: 'm'.repeat(LIMITE_ID),
      taskId: 't'.repeat(LIMITE_ID),
      contextId: 'c'.repeat(LIMITE_ID),
      parts: [{ text: 'x'.repeat(LIMITE_TEXTO_MENSAGEM) }],
    };
    await rpc(enviar(message));
    expect(servico.envios).toHaveLength(1);
    expect(servico.envios[0]?.params.message).toMatchObject({ taskId: message.taskId, contextId: message.contextId });
  });

  it('exatamente LIMITE_PARTES partes (texto somando o limite) passa', async () => {
    const porParte = LIMITE_TEXTO_MENSAGEM / LIMITE_PARTES;
    const parts = Array.from({ length: LIMITE_PARTES }, () => ({ text: 'x'.repeat(porParte) }));
    const corpo = enviar({ ...msgValida, parts });
    expect(Buffer.byteLength(JSON.stringify(corpo))).toBeLessThan(4096);
    await rpc(corpo);
    expect(servico.envios).toHaveLength(1);
    expect(servico.envios[0]?.params.message.parts).toHaveLength(LIMITE_PARTES);
  });

  it('limite padrao do corpo e 64 KiB', () => {
    expect(LIMITE_CORPO_PADRAO).toBe(64 * 1024);
  });
});

describe('notificacoes JSON-RPC (sem membro id)', () => {
  async function cru(corpo: unknown) {
    const r = await fetch(`${base}/a2a`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(corpo),
    });
    return { status: r.status, bruto: await r.text() };
  }

  it('SendMessage sem id: processa e responde 204 sem corpo', async () => {
    const r = await cru({ jsonrpc: '2.0', method: 'SendMessage', params: { message: msgValida } });
    expect(r).toEqual({ status: 204, bruto: '' });
    expect(servico.envios).toHaveLength(1);
  });

  it('GetTask sem id: 204 sem corpo', async () => {
    const r = await cru({ jsonrpc: '2.0', method: 'GetTask', params: { id: 'task-1' } });
    expect(r).toEqual({ status: 204, bruto: '' });
  });

  it.each([
    ['metodo desconhecido', { jsonrpc: '2.0', method: 'CancelTask', params: {} }],
    ['params invalidos', { jsonrpc: '2.0', method: 'SendMessage', params: {} }],
  ])('notificacao com erro (%s): ainda sem resposta', async (_nome, corpo) => {
    expect(await cru(corpo)).toEqual({ status: 204, bruto: '' });
  });

  it('erro do nucleo numa notificacao: 204 sem corpo', async () => {
    servico.aoEnviar = () => {
      throw new ErroA2A('x', CODIGOS_A2A.taskNotFound);
    };
    expect(await cru({ jsonrpc: '2.0', method: 'SendMessage', params: { message: msgValida } })).toEqual({ status: 204, bruto: '' });
  });

  it('request invalido sem id ainda recebe -32600 com id null', async () => {
    const { body } = await rpc({ method: 'SendMessage', params: {} });
    expect(codigo(body)).toBe(CODIGOS_A2A.invalidRequest);
    expect(body['id']).toBeNull();
  });

  it('id null explicito NAO e notificacao: recebe resposta com id null', async () => {
    const { status, body } = await rpc({ jsonrpc: '2.0', id: null, method: 'GetTask', params: { id: 'task-1' } });
    expect(status).toBe(200);
    expect(body['id']).toBeNull();
    expect(body['result']).toBeDefined();
  });
});

describe('roteamento HTTP', () => {
  it.each(['/', '/a2a/x', '/.well-known/outro.json', '/mcp'])('404 em %s', async (caminho) => {
    const r = await fetch(`${base}${caminho}`);
    expect(r.status).toBe(404);
  });

  it('405 em metodo HTTP errado nos caminhos conhecidos', async () => {
    expect((await fetch(`${base}/a2a`)).status).toBe(405);
    expect((await fetch(`${base}/.well-known/agent-card.json`, { method: 'POST' })).status).toBe(405);
  });

  it('query string nao atrapalha o roteamento', async () => {
    const r = await fetch(`${base}/.well-known/agent-card.json?x=1`);
    expect(r.status).toBe(200);
  });
});
