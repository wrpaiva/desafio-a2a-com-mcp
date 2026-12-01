/**
 * Fluxo do avaliador (README, passos 3 e 5-13) automatizado contra os dois processos
 * reais. Os passos rodam em ordem sobre o MESMO par de processos (como o avaliador faria),
 * entao cada passo depende das reservas criadas pelos anteriores.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adulterar,
  artefatoReserva,
  h,
  novoTraceparent,
  PADRAO_REQUEST_STATE,
  Sistema,
  tarefa,
  TEM_BUILD,
  textoStatus,
} from './harness.js';

const WIRE_CARD = JSON.parse(
  readFileSync(new URL('../exemplos/wire/07-a2a-agent-card.json', import.meta.url), 'utf8'),
) as { response: { httpStatus: number; body: any } };

const PEDIDO_GARAGEM = `reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=Marty`;
const ARGS_GARAGEM = { sala: 'sala-garagem', inicio: h('14:00'), fim: h('15:00'), responsavel: 'Validador' };

function idDaLinha(linha: string): string {
  const m = /\bid=(\S+)/.exec(linha);
  if (!m) throw new Error(`linha sem id: ${linha}`);
  return m[1]!;
}

describe.skipIf(!TEM_BUILD)('sistema e2e: fluxo do avaliador (passos 3, 5-13)', () => {
  let s: Sistema;

  beforeAll(async () => {
    s = await Sistema.iniciar();
  });
  afterAll(async () => {
    await s?.parar();
  });

  it('passo 3: Agent Card igual ao wire 07 (modulo url)', async () => {
    const r = await s.card();
    expect(r.status).toBe(WIRE_CARD.response.httpStatus);
    const esperado = structuredClone(WIRE_CARD.response.body);
    esperado.supportedInterfaces[0].url = `${s.urlAgente}/a2a`;
    expect(r.body).toEqual(esperado);
  });

  it('passos 5-8: tools/list antes do 1o tools/call; trace-id em todo request MCP da Task; retry com id novo; COMPLETED via GetTask (CT-035, CT-036, CT-038, CT-040)', async () => {
    const { traceparent, traceId } = novoTraceparent();
    const antes = s.linhasMcp().length;

    const pausa = tarefa(await s.enviar(PEDIDO_GARAGEM, { traceparent }));
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(pausa)).toBe('alternativas: sala-fusca, sala-mirante');
    expect(pausa.artifacts).toEqual([]);

    const durante = tarefa(await s.obter(pausa.id));
    expect(durante.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(durante)).toBe('alternativas: sala-fusca, sala-mirante');
    expect(durante.history.map((m: any) => m.role)).toEqual(['ROLE_USER', 'ROLE_AGENT']);

    // Continuacao SEM header traceparent: o agente reusa o trace da Task.
    const fim = tarefa(await s.enviar('escolha=sala-mirante', { taskId: pausa.id }));
    expect(fim.status.state).toBe('TASK_STATE_COMPLETED');

    const get = tarefa(await s.obter(pausa.id));
    expect(get.status.state).toBe('TASK_STATE_COMPLETED');
    expect(get.artifacts).toHaveLength(1);
    expect(get.artifacts[0].name).toBe('reserva');
    expect(artefatoReserva(get)).toEqual({
      reserva: expect.stringMatching(/^res-\d+$/),
      sala: 'sala-mirante',
      inicio: h('14:00'),
      fim: h('15:00'),
      responsavel: 'Marty',
      politica: '2026-11-01',
    });
    expect(textoStatus(get)).toBe(`Reserva ${String(artefatoReserva(get).reserva)} confirmada na sala-mirante.`);

    // Passo 5: tools/list do boot antes do primeiro tools/call.
    const todas = s.linhasMcp();
    const iList = todas.findIndex((l) => l.includes('method=tools/list '));
    const iCall = todas.findIndex((l) => l.includes('method=tools/call '));
    expect(iList).toBeGreaterThanOrEqual(0);
    expect(iCall).toBeGreaterThan(iList);

    // CT-038: TODA linha MCP desta Task (nenhum outro trafego no meio) leva o trace-id.
    const daTask = todas.slice(antes);
    expect(daTask.length).toBeGreaterThanOrEqual(3);
    for (const l of daTask) expect(l).toMatch(new RegExp(`traceparent=00-${traceId}-[0-9a-f]{16}-[0-9a-f]{2}$`));
    expect(daTask.some((l) => l.includes('method=resources/read'))).toBe(true);

    // Passo 6 / CT-035: par de tools/call reservar_sala com ids diferentes.
    const calls = daTask.filter((l) => l.includes('method=tools/call') && l.includes('name=reservar_sala'));
    expect(calls).toHaveLength(2);
    expect(idDaLinha(calls[0]!)).not.toBe(idDaLinha(calls[1]!));
  });

  it('passo 9: repetir o passo 7 e recusar -> CANCELED, sem reservar', async () => {
    const pausa = tarefa(await s.enviar(PEDIDO_GARAGEM));
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    // sala-mirante 14-15 foi reservada no passo 8: so sobra a sala-fusca.
    expect(textoStatus(pausa)).toBe('alternativas: sala-fusca');
    const fim = tarefa(await s.enviar('escolha=recusar', { taskId: pausa.id }));
    expect(fim.status.state).toBe('TASK_STATE_CANCELED');
    expect(fim.artifacts).toEqual([]);
    expect(tarefa(await s.obter(pausa.id)).status.state).toBe('TASK_STATE_CANCELED');
    const r = await s.consultarMcp('sala-fusca', h('14:00'), h('15:00'));
    expect(r.body.result.structuredContent.livre).toBe(true);
  });

  it('passo 10: sala-inexistente -> FAILED com a mensagem da tool no status e no history', async () => {
    const t = tarefa(
      await s.enviar(`reservar sala=sala-inexistente inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc`),
    );
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toContain('Sala inexistente: sala-inexistente');
    const get = tarefa(await s.obter(t.id));
    expect(get.status.state).toBe('TASK_STATE_FAILED');
    const textos = get.history.flatMap((m: any) => m.parts.map((p: any) => p.text as string));
    expect(textos.some((x: string) => x.includes('Sala inexistente: sala-inexistente'))).toBe(true);
  });

  it('passo 11: requestState adulterado direto no MCP -> -32602', async () => {
    const r = await s.reservarMcp(ARGS_GARAGEM);
    const res = r.body.result;
    expect(res.resultType, r.bruto).toBe('input_required');
    expect(res.requestState).toMatch(PADRAO_REQUEST_STATE);
    const chave = Object.keys(res.inputRequests)[0]!;
    const ret = await s.retomarMcp(ARGS_GARAGEM, chave, { action: 'accept', content: { sala: 'sala-fusca' } }, adulterar(res.requestState));
    expect(ret.body.error?.code, ret.bruto).toBe(-32602);
    expect(ret.body.result).toBeUndefined();
  });

  it('passo 12: mesmo requestState, MCP reiniciado (mesmo segredo) -> reserva concluida (CT-024)', async () => {
    const r = await s.reservarMcp(ARGS_GARAGEM);
    const res = r.body.result;
    expect(res.resultType, r.bruto).toBe('input_required');
    const chave = Object.keys(res.inputRequests)[0]!;
    const alternativa = res.inputRequests[chave].params.requestedSchema.properties.sala.enum?.[0] ??
      res.inputRequests[chave].params.requestedSchema.properties.sala.const;
    expect(alternativa).toBe('sala-fusca');
    await s.reiniciarMcp();
    const ret = await s.retomarMcp(ARGS_GARAGEM, chave, { action: 'accept', content: { sala: 'sala-fusca' } }, res.requestState);
    expect(ret.body.error, ret.bruto).toBeUndefined();
    expect(ret.body.result.resultType).toBe('complete');
    expect(ret.body.result.isError).not.toBe(true);
    expect(ret.body.result.structuredContent).toMatchObject({ reservado: true, sala: 'sala-fusca', inicio: h('14:00') });
  });

  it('passo 12 via agente: Task pausada, MCP reiniciado, continuacao A2A -> COMPLETED', async () => {
    const { traceparent, traceId } = novoTraceparent();
    const pausa = tarefa(
      await s.enviar(`reservar sala=sala-fusca inicio=${h('16:00')} fim=${h('17:00')} responsavel=Jennifer`, { traceparent }),
    );
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(pausa)).toBe('alternativas: sala-garagem, sala-mirante');

    await s.reiniciarMcp();
    const antes = s.linhasMcp().length;
    const fim = tarefa(await s.enviar('escolha=sala-garagem', { taskId: pausa.id }));
    expect(fim.status.state, JSON.stringify(fim)).toBe('TASK_STATE_COMPLETED');
    expect(artefatoReserva(fim)).toMatchObject({
      sala: 'sala-garagem',
      inicio: h('16:00'),
      fim: h('17:00'),
      responsavel: 'Jennifer',
      politica: '2026-11-01',
    });
    // O retry chegou ao processo NOVO com o trace da Task.
    const novas = s.linhasMcp().slice(antes);
    const retry = novas.filter((l) => l.includes('method=tools/call') && l.includes('name=reservar_sala'));
    expect(retry).toHaveLength(1);
    for (const l of novas) expect(l).toContain(`traceparent=00-${traceId}-`);
  });

  it('passo 13: conflito sem capability elicitation direto no MCP -> -32021 e HTTP 400', async () => {
    const r = await s.reservarMcp(ARGS_GARAGEM, { capabilities: {} });
    expect(r.status).toBe(400);
    expect(r.body.error?.code, r.bruto).toBe(-32021);
    expect(r.body.error.data).toHaveProperty('requiredCapabilities');
  });

  it('CT-039: nenhum requestState em resposta A2A nem no stderr do agente', () => {
    expect(s.corposA2A.length).toBeGreaterThan(5);
    for (const corpo of s.corposA2A) expect(corpo).not.toMatch(PADRAO_REQUEST_STATE);
    expect(s.agente.stderr).not.toMatch(PADRAO_REQUEST_STATE);
  });
});
