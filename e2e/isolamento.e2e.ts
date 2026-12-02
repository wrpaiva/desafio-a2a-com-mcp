/**
 * Isolamento entre Tasks pausadas (CT-034) e continuacoes concorrentes da mesma Task.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artefatoReserva, h, novoTraceparent, Sistema, tarefa, TEM_BUILD, textoStatus } from './harness.js';

describe.skipIf(!TEM_BUILD)('sistema e2e: isolamento de Tasks', () => {
  let s: Sistema;

  beforeAll(async () => {
    s = await Sistema.iniciar();
  });
  afterAll(async () => {
    await s?.parar();
  });

  async function conflitos(sala: string, inicio: string, fim: string): Promise<any[]> {
    const r = await s.consultarMcp(sala, inicio, fim);
    expect(r.body.result?.structuredContent, r.bruto).toBeDefined();
    return r.body.result.structuredContent.conflitos as any[];
  }

  it('CT-034: duas Tasks pausadas ao mesmo tempo, retomadas em ordem inversa, concluem cada uma com a sua reserva', async () => {
    const [ra, rb] = await Promise.all([
      s.enviar(`reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=Marty`),
      s.enviar(`reservar sala=sala-fusca inicio=${h('16:00')} fim=${h('17:00')} responsavel=Jennifer`),
    ]);
    const a = tarefa(ra);
    const b = tarefa(rb);
    expect(a.id).not.toBe(b.id);
    expect(a.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(b.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(a)).toBe('alternativas: sala-fusca, sala-mirante');
    expect(textoStatus(b)).toBe('alternativas: sala-garagem, sala-mirante');

    // Ordem inversa: B primeiro, as duas na sala-mirante (intervalos distintos).
    const fimB = tarefa(await s.enviar('escolha=sala-mirante', { taskId: b.id }));
    expect(fimB.status.state).toBe('TASK_STATE_COMPLETED');
    expect(tarefa(await s.obter(a.id)).status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    const fimA = tarefa(await s.enviar('escolha=sala-mirante', { taskId: a.id }));
    expect(fimA.status.state).toBe('TASK_STATE_COMPLETED');

    const resA = artefatoReserva(fimA);
    const resB = artefatoReserva(fimB);
    expect(resA).toMatchObject({ sala: 'sala-mirante', inicio: h('14:00'), fim: h('15:00'), responsavel: 'Marty', politica: '2026-11-01' });
    expect(resB).toMatchObject({ sala: 'sala-mirante', inicio: h('16:00'), fim: h('17:00'), responsavel: 'Jennifer', politica: '2026-11-01' });
    expect(resA.reserva).not.toBe(resB.reserva);

    expect(await conflitos('sala-mirante', h('14:00'), h('15:00'))).toEqual([
      { id: resA.reserva, inicio: h('14:00'), fim: h('15:00'), responsavel: 'Marty' },
    ]);
    expect(await conflitos('sala-mirante', h('16:00'), h('17:00'))).toEqual([
      { id: resB.reserva, inicio: h('16:00'), fim: h('17:00'), responsavel: 'Jennifer' },
    ]);
  });

  it('N Tasks pausadas disputando a mesma alternativa: uma reserva por sala, nunca reserva dupla', async () => {
    const DIA_N = '2026-11-05';
    const ini = h('11:00', DIA_N);
    const fim = h('12:00', DIA_N);
    const N = 8;
    const base = tarefa(await s.enviar(`reservar sala=sala-garagem inicio=${ini} fim=${fim} responsavel=Doc`));
    expect(base.status.state).toBe('TASK_STATE_COMPLETED');

    const pausadas = (
      await Promise.all(
        Array.from({ length: N }, (_, i) => s.enviar(`reservar sala=sala-garagem inicio=${ini} fim=${fim} responsavel=P${i}`)),
      )
    ).map(tarefa);
    for (const t of pausadas) {
      expect(t.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      expect(textoStatus(t)).toBe('alternativas: sala-fusca, sala-mirante');
    }

    // 1a rodada: todas escolhem sala-fusca ao mesmo tempo -> uma vence; as outras sao
    // pausadas de novo com a lista recalculada pelo servidor.
    const r1 = (await Promise.all(pausadas.map((t) => s.enviar('escolha=sala-fusca', { taskId: t.id })))).map(tarefa);
    const venc1 = r1.filter((t) => t.status.state === 'TASK_STATE_COMPLETED');
    const resto = r1.filter((t) => t.status.state !== 'TASK_STATE_COMPLETED');
    expect(venc1).toHaveLength(1);
    expect(artefatoReserva(venc1[0])).toMatchObject({ sala: 'sala-fusca', inicio: ini, fim });
    for (const t of resto) {
      expect(t.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      expect(textoStatus(t)).toBe('alternativas: sala-mirante');
    }

    // 2a rodada: as restantes escolhem sala-mirante -> uma vence; sem alternativas, as outras FAILED.
    const r2 = (await Promise.all(resto.map((t) => s.enviar('escolha=sala-mirante', { taskId: t.id })))).map(tarefa);
    const venc2 = r2.filter((t) => t.status.state === 'TASK_STATE_COMPLETED');
    expect(venc2).toHaveLength(1);
    expect(artefatoReserva(venc2[0])).toMatchObject({ sala: 'sala-mirante', inicio: ini, fim });
    for (const t of r2.filter((x) => x.status.state !== 'TASK_STATE_COMPLETED')) {
      expect(t.status.state).toBe('TASK_STATE_FAILED');
      expect(textoStatus(t)).toBe('Sem alternativas disponiveis no intervalo');
    }

    for (const sala of ['sala-garagem', 'sala-fusca', 'sala-mirante']) {
      expect(await conflitos(sala, ini, fim), sala).toHaveLength(1);
    }
  });

  it('continuacoes concorrentes da mesma Task: um unico retry MCP, uma COMPLETED, a outra erro, uma reserva so', async () => {
    const base = tarefa(await s.enviar(`reservar sala=sala-porao inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc`));
    expect(base.status.state).toBe('TASK_STATE_COMPLETED');

    const { traceparent, traceId } = novoTraceparent();
    const pausa = tarefa(
      await s.enviar(`reservar sala=sala-porao inicio=${h('09:00')} fim=${h('10:00')} responsavel=Biff`, { traceparent }),
    );
    expect(pausa.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    // capacidade >= 6, ordem por capacidade e depois id, no maximo 3.
    expect(textoStatus(pausa)).toBe('alternativas: sala-fusca, sala-garagem, sala-mirante');

    const respostas = await Promise.all([
      s.enviar('escolha=sala-garagem', { taskId: pausa.id }),
      s.enviar('escolha=sala-garagem', { taskId: pausa.id }),
      s.enviar('escolha=sala-fusca', { taskId: pausa.id }),
    ]);
    const ok = respostas.filter((r) => r.body.result !== undefined);
    const erros = respostas.filter((r) => r.body.error !== undefined);
    expect(ok, respostas.map((r) => r.bruto).join('\n')).toHaveLength(1);
    expect(erros).toHaveLength(2);
    for (const e of erros) expect(e.body.error.code, e.bruto).toBe(-32004);
    const vencedora = tarefa(ok[0]!);
    expect(vencedora.status.state).toBe('TASK_STATE_COMPLETED');
    const sala = artefatoReserva(vencedora).sala as string;

    const final = tarefa(await s.obter(pausa.id));
    expect(final.status.state).toBe('TASK_STATE_COMPLETED');
    expect(final.artifacts).toHaveLength(1);

    const calls = s
      .linhasMcp()
      .filter((l) => l.includes(`traceparent=00-${traceId}-`) && l.includes('method=tools/call') && l.includes('name=reservar_sala'));
    expect(calls).toHaveLength(2); // inicial + exatamente um retry

    expect(await conflitos(sala, h('09:00'), h('10:00'))).toHaveLength(1);
    const outra = sala === 'sala-garagem' ? 'sala-fusca' : 'sala-garagem';
    expect(await conflitos(outra, h('09:00'), h('10:00'))).toEqual([]);
  });
});
