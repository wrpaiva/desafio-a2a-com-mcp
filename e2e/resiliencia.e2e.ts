/**
 * Resiliencia da ponte contra o MCP fora do ar (processos reais):
 * - MCP cai com a Task pausada: a continuacao devolve a Task a INPUT_REQUIRED com a MESMA
 *   linha `alternativas: ...` (requestState ainda valido); o MCP volta com o mesmo segredo e
 *   reenviar a escolha conclui a reserva, com o mesmo trace-id.
 * - Agente sobe antes do MCP e o primeiro SendMessage chega logo depois que o MCP sobe (ainda
 *   no backoff da descoberta): o agente antecipa a descoberta, entao todo request MCP da Task
 *   leva traceparent (o probe `server/discover` fica fora dela).
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { afterEach, describe, expect, it } from 'vitest';
import {
  aguardar,
  artefatoReserva,
  h,
  novoTraceparent,
  PADRAO_REQUEST_STATE,
  Sistema,
  tarefa,
  TEM_BUILD,
  textoStatus,
} from './harness.js';

describe.skipIf(!TEM_BUILD)('sistema e2e: resiliencia com o MCP fora do ar', () => {
  let s: Sistema | undefined;

  afterEach(async () => {
    await s?.parar();
    s = undefined;
  });

  it('MCP cai durante a pausa: continuacao volta a INPUT_REQUIRED; MCP volta e reenviar a escolha conclui', async () => {
    s = await Sistema.iniciar();
    const { traceparent, traceId } = novoTraceparent();
    const pausa = tarefa(await s.enviar(`reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=Marty`, { traceparent }));
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    const linha: string = textoStatus(pausa);
    expect(linha).toBe('alternativas: sala-fusca, sala-mirante');

    await s.mcp.parar();
    const fora = tarefa(await s.enviar('escolha=sala-mirante', { taskId: pausa.id }));
    expect(fora.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(fora)).toBe(linha); // byte a byte
    expect(s.agente.stderr).toContain('mcp.indisponivel');

    const consulta = tarefa(await s.obter(String(pausa.id)));
    expect(consulta.status.state).toBe('TASK_STATE_INPUT_REQUIRED');

    await s.subirMcp(); // mesmo segredo: o requestState guardado continua valido
    const fim = tarefa(await s.enviar('escolha=sala-mirante', { taskId: pausa.id }));
    expect(fim.status.state).toBe('TASK_STATE_COMPLETED');
    expect(artefatoReserva(fim)).toMatchObject({ sala: 'sala-mirante', responsavel: 'Marty', politica: '2026-11-01' });

    // o retry depois do restart leva o trace da Task
    const retries = s.linhasMcp().filter((l) => l.includes('method=tools/call ') && l.includes(traceId));
    expect(retries.length).toBeGreaterThanOrEqual(2); // chamada original + retry
    for (const corpo of s.corposA2A) expect(corpo).not.toMatch(PADRAO_REQUEST_STATE);
  });

  it('primeiro SendMessage logo apos o MCP subir (agente no backoff): todo request da Task tem traceparent', async () => {
    s = await Sistema.iniciar({ agenteAntes: true });
    const sis = s;
    // deixa o backoff crescer o bastante para o SendMessage cair dentro de um sono
    await aguardar(
      () => (sis.agente.stderr.match(/mcp\.descoberta\.falha/g) ?? []).length >= 4,
      15_000,
      () => `poucas falhas de descoberta:\n${sis.agente.stderr}`,
    );
    await sis.subirMcp();
    const { traceparent, traceId } = novoTraceparent();
    const inicio = Date.now();
    const t = tarefa(await sis.enviar(`reservar sala=sala-porao inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc`, { traceparent }));
    expect(t.status.state).toBe('TASK_STATE_COMPLETED');
    // Prova so que o SendMessage NAO trava (descoberta presa, ou esperando o timeout de 60 s
    // do SDK). Que ele acorda o backoff em vez de esperar o sono e coberto de forma
    // deterministica em agente/test/a2a-descoberta.test.ts; aqui, um limite de relogio
    // apertado (< 5 s, o backoff maximo) flakaria em runner lento. 15 s: acima do backoff
    // maximo (5 s), bem abaixo dos 60 s do SDK e do testTimeout (30 s).
    expect(Date.now() - inicio).toBeLessThan(15_000);
    expect(sis.agente.stderr).toContain('mcp.descoberta.ok');

    const linhas = sis.linhasMcp();
    const primeiraDaTask = linhas.findIndex((l) => l.includes(traceId));
    expect(primeiraDaTask).toBeGreaterThan(0);
    // descoberta (probe + tools/list, sem trace) inteira antes da Task
    const antes = linhas.slice(0, primeiraDaTask);
    expect(antes.some((l) => l.includes('method=tools/list '))).toBe(true);
    // depois que a Task comeca, nenhum request sem traceparent
    for (const l of linhas.slice(primeiraDaTask)) expect(l).toContain(`traceparent=00-${traceId}-`);
  });
});
