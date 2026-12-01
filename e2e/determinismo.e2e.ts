/**
 * Determinismo: o mesmo pedido em estado novo (processos novos) gera exatamente a mesma
 * mensagem de status e o mesmo estado final. Sem LLM, sem aleatoriedade no dominio.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artefatoReserva, h, Sistema, tarefa, TEM_BUILD, textoStatus } from './harness.js';

const PEDIDO = `reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=Marty`;

interface Resumo {
  pausa: string;
  estadoFinal: string;
  textoFinal: string;
  artefato: Record<string, unknown>;
  history: { role: string; texto: string }[];
  falha: string;
}

async function rodada(s: Sistema): Promise<Resumo> {
  const pausa = tarefa(await s.enviar(PEDIDO));
  expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
  await s.enviar('escolha=sala-fusca', { taskId: pausa.id });
  const fim = tarefa(await s.obter(pausa.id));
  const falha = tarefa(await s.enviar(`reservar sala=sala-porao inicio=${h('19:00')} fim=${h('21:00')} responsavel=Doc`));
  expect(falha.status.state).toBe('TASK_STATE_FAILED');
  return {
    pausa: textoStatus(pausa),
    estadoFinal: fim.status.state,
    textoFinal: textoStatus(fim),
    artefato: artefatoReserva(fim),
    history: fim.history.map((m: any) => ({ role: m.role, texto: m.parts.map((p: any) => p.text).join('') })),
    falha: textoStatus(falha),
  };
}

describe.skipIf(!TEM_BUILD)('sistema e2e: determinismo', () => {
  const sistemas: Sistema[] = [];

  beforeAll(async () => {
    sistemas.push(...(await Promise.all([Sistema.iniciar(), Sistema.iniciar()])));
  });
  afterAll(async () => {
    await Promise.all(sistemas.map((s) => s.parar()));
  });

  it('mesmo pedido, estado novo -> mesma pausa, mesmo estado final, mesmo artifact', async () => {
    const [r1, r2] = await Promise.all(sistemas.map(rodada));
    expect(r1!.pausa).toBe('alternativas: sala-fusca, sala-mirante');
    expect(r1!.estadoFinal).toBe('TASK_STATE_COMPLETED');
    expect(r1!.artefato).toMatchObject({ sala: 'sala-fusca', politica: '2026-11-01' });
    expect(r1!.falha).toContain('Fora da janela de uso: a politica permite reservas entre 08:00 e 20:00');
    expect(r2).toEqual(r1);
  });
});
