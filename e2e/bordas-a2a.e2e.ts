/**
 * Bordas do lado A2A contra os dois processos reais: escolha invalida, continuacao em
 * Task terminal, taskId desconhecido, erros JSON-RPC, texto invalido e vazamento de
 * requestState (CT-039).
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { h, novoTraceparent, PADRAO_REQUEST_STATE, Sistema, tarefa, TEM_BUILD, textoStatus } from './harness.js';

const PEDIDO_GARAGEM = `reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=Marty`;
const FORMATOS =
  'reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome> | escolha=<id> ou escolha=recusar';

describe.skipIf(!TEM_BUILD)('sistema e2e: bordas A2A', () => {
  let s: Sistema;

  beforeAll(async () => {
    s = await Sistema.iniciar();
  });
  afterAll(async () => {
    await s?.parar();
  });

  const callsReserva = () => s.linhasMcp().filter((l) => l.includes('method=tools/call') && l.includes('name=reservar_sala'));

  it('escolha invalida mantem INPUT_REQUIRED e repete a linha byte a byte, sem chamar o MCP; depois conclui', async () => {
    const pausa = tarefa(await s.enviar(PEDIDO_GARAGEM));
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    const linha = textoStatus(pausa);
    expect(linha).toBe('alternativas: sala-fusca, sala-mirante');
    const nCalls = callsReserva().length;

    for (const texto of ['escolha=sala-aquario', 'escolha=sala-garagem', 'oi', 'escolha=Sala-Fusca']) {
      const r = await s.enviar(texto, { taskId: pausa.id });
      const t = tarefa(r);
      expect(t.id).toBe(pausa.id);
      expect(t.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      expect(t.status.message.parts).toEqual([{ text: linha }]);
      expect(Buffer.from(textoStatus(t)).equals(Buffer.from(linha))).toBe(true);
    }
    expect(callsReserva().length).toBe(nCalls);

    const get = tarefa(await s.obter(pausa.id));
    expect(get.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(get)).toBe(linha);
    // 1 pedido + 1 pausa + 4 x (usuario + repeticao)
    expect(get.history).toHaveLength(10);

    const fim = tarefa(await s.enviar('escolha=sala-fusca', { taskId: pausa.id }));
    expect(fim.status.state).toBe('TASK_STATE_COMPLETED');
    expect(callsReserva().length).toBe(nCalls + 1);

    // Continuacao numa Task terminal -> erro JSON-RPC (-32004), sem result, sem MCP.
    for (const texto of ['escolha=sala-mirante', 'escolha=recusar']) {
      const r = await s.enviar(texto, { taskId: pausa.id });
      expect(r.status).toBe(200);
      expect(r.body.result, r.bruto).toBeUndefined();
      expect(r.body.error.code).toBe(-32004);
      expect(r.body.error.message).toContain('TASK_STATE_COMPLETED');
    }
    expect(callsReserva().length).toBe(nCalls + 1);
    expect(tarefa(await s.obter(pausa.id)).status.state).toBe('TASK_STATE_COMPLETED');
  });

  it('continuacao em Task CANCELED tambem -> -32004', async () => {
    const pausa = tarefa(await s.enviar(`reservar sala=sala-fusca inicio=${h('16:00')} fim=${h('17:00')} responsavel=Doc`));
    expect(textoStatus(pausa)).toBe('alternativas: sala-garagem, sala-mirante');
    expect(tarefa(await s.enviar('escolha=recusar', { taskId: pausa.id })).status.state).toBe('TASK_STATE_CANCELED');
    const r = await s.enviar('escolha=sala-garagem', { taskId: pausa.id });
    expect(r.body.error?.code, r.bruto).toBe(-32004);
  });

  it('taskId desconhecido -> -32001 (SendMessage e GetTask)', async () => {
    const r1 = await s.enviar('escolha=sala-fusca', { taskId: 'task-nao-existe' });
    expect(r1.body.result).toBeUndefined();
    expect(r1.body.error.code).toBe(-32001);
    const r2 = await s.obter('task-nao-existe');
    expect(r2.body.result).toBeUndefined();
    expect(r2.body.error.code).toBe(-32001);
    expect(r2.body.id).toBeTypeOf('number');
  });

  it('JSON malformado -> -32700 com id null', async () => {
    const r = await s.a2aCru('{"jsonrpc":"2.0","id":1,"method":"SendMessage",');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  });

  it('metodo desconhecido -> -32601; request invalido -> -32600', async () => {
    const r = await s.a2aCru({ jsonrpc: '2.0', id: 'x1', method: 'CancelTask', params: { id: 'a' } });
    expect(r.body.id).toBe('x1');
    expect(r.body.error.code).toBe(-32601);
    const inv = await s.a2aCru({ jsonrpc: '1.0', id: 7, method: 'GetTask', params: { id: 'a' } });
    expect(inv.body.id).toBe(7);
    expect(inv.body.error.code).toBe(-32600);
  });

  it('params invalidos -> -32602', async () => {
    const casos: [string, unknown][] = [
      ['SendMessage', {}],
      ['SendMessage', { message: { role: 'ROLE_USER', parts: [{ text: 'x' }] } }],
      ['SendMessage', { message: { messageId: 'm1', role: 'ROLE_AGENT', parts: [{ text: 'x' }] } }],
      ['SendMessage', { message: { messageId: 'm1', role: 'ROLE_USER', parts: 'x' } }],
      ['GetTask', {}],
      ['GetTask', { id: 42 }],
    ];
    for (const [metodo, params] of casos) {
      const r = await s.rpc(metodo, params);
      expect(r.body.result, `${metodo} ${JSON.stringify(params)}`).toBeUndefined();
      expect(r.body.error.code, `${metodo} ${JSON.stringify(params)}`).toBe(-32602);
    }
  });

  it('texto invalido -> FAILED com mensagem deterministica, sem chamar tools/call', async () => {
    const nCalls = s.linhasMcp().filter((l) => l.includes('method=tools/call')).length;
    const esperados: [string, string][] = [
      ['ola mundo', `Pedido invalido: comando desconhecido; esperado: ${FORMATOS}`],
      ['reservar sala=sala-porao', 'Pedido invalido: pedido mal formado; esperado: reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>'],
      [
        'escolha=sala-fusca',
        'Pedido invalido: escolha so vale como continuacao de uma Task pausada (envie o taskId); esperado: reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>',
      ],
    ];
    for (const [texto, msg] of esperados) {
      for (let i = 0; i < 2; i++) {
        const t = tarefa(await s.enviar(texto));
        expect(t.status.state).toBe('TASK_STATE_FAILED');
        expect(textoStatus(t)).toBe(msg);
        expect(t.artifacts).toEqual([]);
        expect(tarefa(await s.obter(t.id)).status.state).toBe('TASK_STATE_FAILED');
      }
    }
    expect(s.linhasMcp().filter((l) => l.includes('method=tools/call')).length).toBe(nCalls);
  });

  it('erro de dominio do MCP (duracao > 2h) -> FAILED com a mensagem exata da tool', async () => {
    const t = tarefa(await s.enviar(`reservar sala=sala-porao inicio=${h('09:00')} fim=${h('12:00')} responsavel=Doc`));
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toContain('Duracao acima do limite: a politica permite no maximo 2 horas');
  });

  it('CT-039: o requestState do MCP nunca aparece em corpo A2A nem no stderr do agente', async () => {
    // Aprende o formato do token direto no MCP.
    const direto = await s.reservarMcp({ sala: 'sala-garagem', inicio: h('14:00'), fim: h('15:00'), responsavel: 'X' }, {
      traceparent: novoTraceparent().traceparent,
    });
    const token = direto.body.result?.requestState as string;
    expect(token, direto.bruto).toMatch(PADRAO_REQUEST_STATE);
    expect(token.length).toBeGreaterThan(40);

    // Mais um ciclo completo pelo agente, com GetTask em cada etapa.
    const pausa = tarefa(await s.enviar(`reservar sala=sala-garagem inicio=${h('14:30')} fim=${h('15:30')} responsavel=Biff`));
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    await s.obter(pausa.id);
    await s.enviar('escolha=nada', { taskId: pausa.id });
    await s.enviar('escolha=recusar', { taskId: pausa.id });
    await s.obter(pausa.id);
    await s.card();

    expect(s.corposA2A.length).toBeGreaterThan(30);
    for (const corpo of s.corposA2A) {
      expect(corpo).not.toMatch(PADRAO_REQUEST_STATE);
      expect(corpo).not.toContain(token);
      expect(corpo).not.toMatch(/requestState|request_state|inputRequests|inputResponses/i);
    }
    expect(s.agente.stderr).not.toMatch(PADRAO_REQUEST_STATE);
    expect(s.agente.stderr).not.toContain(token);
  });
});
