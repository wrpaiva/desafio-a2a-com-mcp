/**
 * Agente sobe ANTES do servidor MCP: a descoberta do boot falha, o agente continua de pe
 * (card 200), tenta de novo com backoff e, quando o MCP sobe, atende normalmente, com o
 * `tools/list` antes do primeiro `tools/call`.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aguardar, artefatoReserva, h, Sistema, tarefa, TEM_BUILD, textoStatus } from './harness.js';

describe.skipIf(!TEM_BUILD)('sistema e2e: agente antes do MCP', () => {
  let s: Sistema;

  beforeAll(async () => {
    s = await Sistema.iniciar({ agenteAntes: true });
  });
  afterAll(async () => {
    await s?.parar();
  });

  it('descoberta com retry; serve corretamente depois que o MCP sobe', async () => {
    await aguardar(
      () => s.agente.stderr.includes('mcp.descoberta.falha'),
      5000,
      () => `sem falha de descoberta registrada:\n${s.agente.stderr}`,
    );
    expect(s.agente.stderr).not.toContain('mcp.descoberta.ok');
    const card = await s.card();
    expect(card.status).toBe(200);

    await s.subirMcp();
    await s.aguardarPronto(10_000);

    const pausa = tarefa(await s.enviar(`reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=Marty`));
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(pausa)).toBe('alternativas: sala-fusca, sala-mirante');
    const fim = tarefa(await s.enviar('escolha=sala-mirante', { taskId: pausa.id }));
    expect(fim.status.state).toBe('TASK_STATE_COMPLETED');
    expect(artefatoReserva(fim)).toMatchObject({ sala: 'sala-mirante', politica: '2026-11-01' });

    const linhas = s.linhasMcp();
    const iList = linhas.findIndex((l) => l.includes('method=tools/list '));
    const iCall = linhas.findIndex((l) => l.includes('method=tools/call '));
    expect(iList).toBeGreaterThanOrEqual(0);
    expect(iCall).toBeGreaterThan(iList);
    // O agente nao caiu e nao reiniciou: um unico "agente.ouvindo".
    expect(s.agente.stderr.split('agente.ouvindo').length - 1).toBe(1);
  });
});
