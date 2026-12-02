import { describe, expect, it } from 'vitest';
import { criarServicoAgente } from '../src/bridge/index.js';
import {
  ErroMcp,
  type ClienteMcp,
  type ContextoChamada,
  type RespostaElicitation,
  type ResultadoTool,
} from '../src/mcp/contrato.js';
import { CODIGOS_A2A, ErroA2A, type ParamsEnviarMensagem, type Tarefa } from '../src/task/contrato.js';
import { gerarIdSequencial } from '../src/task/ids.js';
import { LIMITE_REPETICOES_NO_HISTORICO } from '../src/task/registro.js';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const TRACEPARENT = `00-${TRACE_ID}-00f067aa0ba902b7-01`;
const h = (hora: string) => `2026-11-03T${hora}:00-03:00`;
const SENTINELA = 'SENTINELA-RS-eyJhbGciOiJIUzI1NiJ9.0123456789abcdefghijklmnopqrstuvwxyz';

interface Chamada {
  metodo: 'lerVersaoPolitica' | 'chamarTool' | 'retomarTool';
  nome?: string;
  argumentos?: Readonly<Record<string, unknown>>;
  chave?: string;
  resposta?: RespostaElicitation;
  requestState?: string;
  traceparent: string | undefined;
}

type Roteiro = (c: Chamada) => ResultadoTool | Promise<ResultadoTool>;

function fakeMcp(roteiro: Roteiro, politica: () => Promise<string> = () => Promise.resolve('2026-11-01')) {
  const chamadas: Chamada[] = [];
  const cliente: ClienteMcp = {
    descobrirTools: () => Promise.resolve(['reservar_sala']),
    lerVersaoPolitica(ctx?: ContextoChamada) {
      chamadas.push({ metodo: 'lerVersaoPolitica', traceparent: ctx?.traceparent });
      return politica();
    },
    async chamarTool(nome, argumentos, ctx) {
      const c: Chamada = { metodo: 'chamarTool', nome, argumentos, traceparent: ctx?.traceparent };
      chamadas.push(c);
      return roteiro(c);
    },
    async retomarTool(nome, argumentos, chave, resposta, requestState, ctx) {
      const c: Chamada = { metodo: 'retomarTool', nome, argumentos, chave, resposta, requestState, traceparent: ctx?.traceparent };
      chamadas.push(c);
      return roteiro(c);
    },
  };
  return { cliente, chamadas };
}

const reservado = (args: Readonly<Record<string, unknown>>, sala: string, id = 'res-0003'): ResultadoTool => {
  const e = { reserva: id, reservado: true, sala, inicio: args.inicio, fim: args.fim, responsavel: args.responsavel, politica: '2026-11-01', motivo: null };
  return { tipo: 'completo', isError: false, texto: JSON.stringify(e), estruturado: e };
};
const erroTool = (texto: string): ResultadoTool => ({ tipo: 'completo', isError: true, texto });
const pausa = (alternativas: string[], requestState = SENTINELA, chave = 'k-sala'): ResultadoTool => ({
  tipo: 'input_required',
  chave,
  alternativas,
  requestState,
});
const recusado: ResultadoTool = {
  tipo: 'completo',
  isError: false,
  texto: '{"reservado":false}',
  estruturado: { reservado: false, motivo: 'Usuario recusou as alternativas' },
};

let seq = 0;
function pedido(texto: string, extra: { taskId?: string; contextId?: string } = {}): ParamsEnviarMensagem {
  seq += 1;
  return { message: { messageId: `msg-user-${seq}`, role: 'ROLE_USER', parts: [{ text: texto }], ...extra } };
}
const reservar = (sala: string, ini: string, fim: string, resp = 'Marty') =>
  pedido(`reservar sala=${sala} inicio=${h(ini)} fim=${h(fim)} responsavel=${resp}`);
const textoStatus = (t: Tarefa) => t.status.message?.parts.map((p) => p.text).join(' ');

function servico(roteiro: Roteiro, opcoes: { politica?: () => Promise<string> } = {}) {
  const { cliente, chamadas } = fakeMcp(roteiro, opcoes.politica);
  const logs: string[] = [];
  const s = criarServicoAgente({
    clienteMcp: cliente,
    gerarId: gerarIdSequencial(),
    log: (evento, campos) => logs.push(`${evento} ${JSON.stringify(campos ?? {})}`),
  });
  return { s, chamadas, logs };
}

/** Roteiro padrao: garagem ocupada (pausa), delorean inexistente, resto livre. */
const padrao: Roteiro = (c) => {
  const sala = c.argumentos?.sala;
  if (c.metodo === 'retomarTool') {
    if (c.resposta?.action === 'decline') return recusado;
    if (c.resposta?.action === 'accept') return reservado(c.argumentos ?? {}, c.resposta.content.sala, 'res-0005');
  }
  if (sala === 'sala-garagem') return pausa(['sala-fusca', 'sala-mirante']);
  if (sala === 'sala-delorean') return erroTool('Sala inexistente: sala-delorean');
  return reservado(c.argumentos ?? {}, String(sala));
};

describe('Task nova', () => {
  it('sala livre -> COMPLETED com artifact reserva (politica do resource)', async () => {
    const { s, chamadas } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00', 'Doc'), { traceparent: TRACEPARENT });
    expect(t.id).toMatch(/^task-[0-9a-f]{12}$/);
    expect(t.contextId).toMatch(/^ctx-[0-9a-f]{12}$/);
    expect(t.status.state).toBe('TASK_STATE_COMPLETED');
    expect(textoStatus(t)).toBe('Reserva res-0003 confirmada na sala-porao.');
    expect(t.artifacts).toHaveLength(1);
    const art = t.artifacts[0]!;
    expect(art.name).toBe('reserva');
    expect(art.artifactId).toMatch(/^art-/);
    expect(JSON.parse(art.parts.map((p) => p.text).join(' '))).toEqual({
      reserva: 'res-0003',
      sala: 'sala-porao',
      inicio: h('09:00'),
      fim: h('10:00'),
      responsavel: 'Doc',
      politica: '2026-11-01',
    });
    expect(t.history.map((m) => m.role)).toEqual(['ROLE_USER', 'ROLE_AGENT']);
    expect(t.history[0]).toEqual({
      messageId: expect.stringMatching(/^msg-user-/) as string,
      role: 'ROLE_USER',
      parts: [{ text: `reservar sala=sala-porao inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc` }],
    });
    expect(chamadas.map((c) => c.metodo)).toEqual(['lerVersaoPolitica', 'chamarTool']);
    expect(chamadas[1]).toMatchObject({
      nome: 'reservar_sala',
      argumentos: { sala: 'sala-porao', inicio: h('09:00'), fim: h('10:00'), responsavel: 'Doc' },
    });
    expect(s.obterTarefa(t.id)).toEqual(t);
  });

  it.each([
    ['inicio', { inicio: undefined }],
    ['fim vazio', { fim: '' }],
    ['responsavel nao string', { responsavel: 42 }],
    ['reserva ausente', { reserva: undefined }],
    ['sala vazia', { sala: '' }],
  ])('reservado=true sem campo obrigatorio (%s) -> FAILED "resultado desconhecido" (a reserva provavelmente existe), sem artifact', async (_nome, troca) => {
    const { s, logs } = servico((c) => {
      const ok = reservado(c.argumentos ?? {}, 'sala-porao');
      return { ...ok, estruturado: { ...(ok.tipo === 'completo' ? ok.estruturado : {}), ...troca } } as ResultadoTool;
    });
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00', 'Doc'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toBe('Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao');
    expect(t.artifacts).toHaveLength(0);
    expect(logs.some((l) => l.startsWith('mcp.resultado_desconhecido'))).toBe(true);
  });

  it('reservado=true incompleto no retry (continuacao) tambem -> "resultado desconhecido"', async () => {
    const { s } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca']);
      const ok = reservado(c.argumentos ?? {}, 'sala-fusca');
      return { ...ok, estruturado: { ...(ok.tipo === 'completo' ? ok.estruturado : {}), reserva: undefined } } as ResultadoTool;
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe('Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao');
  });

  it.each([
    ['reservado ausente', { reservado: undefined }],
    ['reservado false', { reservado: false }],
    ['reservado string', { reservado: 'true' }],
    ['sem structuredContent', null],
  ])('sucesso sem reservado=true (%s) -> FAILED "resposta inesperada", sem artifact', async (_nome, troca) => {
    const { s, logs } = servico((c) => {
      const ok = reservado(c.argumentos ?? {}, 'sala-porao');
      if (troca === null) return { tipo: 'completo', isError: false, texto: ok.tipo === 'completo' ? ok.texto : '' };
      return { ...ok, estruturado: { ...(ok.tipo === 'completo' ? ok.estruturado : {}), ...troca } } as ResultadoTool;
    });
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00', 'Doc'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toBe('Resposta inesperada do servidor MCP');
    expect(t.artifacts).toHaveLength(0);
    expect(logs.some((l) => l.startsWith('mcp.inesperado'))).toBe(true);
  });

  it('isError -> FAILED com o texto exato da tool em status.message e no history', async () => {
    const { s } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-delorean', '09:00', '10:00', 'Doc'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(t.status.message).toMatchObject({
      role: 'ROLE_AGENT',
      taskId: t.id,
      contextId: t.contextId,
      parts: [{ text: 'Sala inexistente: sala-delorean' }],
    });
    expect(t.history.at(-1)).toEqual(t.status.message);
    expect(t.artifacts).toEqual([]);
  });

  it('input_required -> INPUT_REQUIRED com "alternativas: ..." na ordem do enum', async () => {
    const { s } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), { traceparent: TRACEPARENT });
    expect(t.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(t)).toBe('alternativas: sala-fusca, sala-mirante');
    expect(t.status.message).toMatchObject({ role: 'ROLE_AGENT', taskId: t.id, contextId: t.contextId });
    expect(t.history.at(-1)).toEqual(t.status.message);
    expect(t.artifacts).toEqual([]);
  });

  it('alternativa unica (const) -> "alternativas: sala-mirante"', async () => {
    const { s } = servico(() => pausa(['sala-mirante']));
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:30', '15:30', 'Biff'), {});
    expect(textoStatus(t)).toBe('alternativas: sala-mirante');
  });

  it('requestState nunca aparece no DTO, no GetTask nem no log', async () => {
    const { s, logs } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), { traceparent: TRACEPARENT });
    for (const corpo of [JSON.stringify(t), JSON.stringify(s.obterTarefa(t.id)), logs.join('\n')]) {
      expect(corpo).not.toContain(SENTINELA.slice(0, 40));
      expect(corpo).not.toContain('k-sala');
    }
  });

  it('trace-id do header em todas as chamadas MCP da Task, span-ids novos', async () => {
    const { s, chamadas } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), { traceparent: TRACEPARENT });
    // continuacao sem header: reusa o trace guardado na Task
    await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(chamadas.map((c) => c.metodo)).toEqual(['lerVersaoPolitica', 'chamarTool', 'retomarTool']);
    const spans = new Set<string>();
    for (const c of chamadas) {
      expect(c.traceparent).toMatch(new RegExp(`^00-${TRACE_ID}-[0-9a-f]{16}-01$`));
      spans.add(c.traceparent!.split('-')[2]!);
    }
    expect(spans.size).toBe(3);
    expect(spans.has('00f067aa0ba902b7')).toBe(false);
  });

  it('sem traceparent (ou invalido): um trace proprio por Task, igual em todas as chamadas dela', async () => {
    const { s, chamadas } = servico(padrao);
    await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    await s.enviarMensagem(reservar('sala-porao', '10:00', '11:00'), { traceparent: 'lixo' });
    const traces = chamadas.map((c) => c.traceparent?.split('-')[1]);
    expect(traces.every((x) => /^[0-9a-f]{32}$/.test(x ?? ''))).toBe(true);
    expect(traces[0]).toBe(traces[1]);
    expect(traces[2]).toBe(traces[3]);
    expect(traces[0]).not.toBe(traces[2]);
  });

  it('comando invalido -> FAILED com mensagem fixa, sem chamar o MCP', async () => {
    const { s, chamadas } = servico(padrao);
    const a = await s.enviarMensagem(pedido('reserve a sala porao amanha'), {});
    const b = await s.enviarMensagem(pedido('reserve a sala porao amanha'), {});
    expect(a.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(a)).toMatch(/^Pedido invalido: comando desconhecido/);
    expect(textoStatus(a)).toBe(textoStatus(b));
    const c = await s.enviarMensagem(pedido('escolha=sala-fusca'), {});
    expect(c.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(c)).toMatch(/^Pedido invalido: escolha so vale como continuacao/);
    expect(chamadas).toEqual([]);
  });

  it('ErroMcp -> FAILED com mensagem generica sanitizada, sem retry', async () => {
    const { s, chamadas, logs } = servico(() => {
      throw new ErroMcp(`Invalid params: ${SENTINELA}`, -32602);
    });
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toBe('Falha ao processar o pedido no servidor MCP');
    expect(JSON.stringify(t)).not.toContain(SENTINELA);
    expect(chamadas.filter((c) => c.metodo === 'chamarTool')).toHaveLength(1);
    expect(logs.some((l) => l.includes('mcp.falha'))).toBe(true);
  });

  it('falha ambigua na chamada inicial -> FAILED com resultado desconhecido; nao enviado -> generica', async () => {
    const casos: [ErroMcp | Error, string][] = [
      [new ErroMcp(`Falha MCP em tools/call reservar_sala: fetch failed ECONNRESET ${SENTINELA}`, undefined, false), 'Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao'],
      [new Error(`inesperado ${SENTINELA}`), 'Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao'],
      [new ErroMcp(`Falha MCP em tools/call reservar_sala: fetch failed ECONNREFUSED ${SENTINELA}`, undefined, true), 'Falha ao processar o pedido no servidor MCP'],
    ];
    for (const [erro, esperado] of casos) {
      const { s, chamadas, logs } = servico(() => {
        throw erro;
      });
      const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
      expect(t.status.state).toBe('TASK_STATE_FAILED');
      expect(textoStatus(t)).toBe(esperado);
      expect(JSON.stringify(t)).not.toContain(SENTINELA);
      expect(chamadas.filter((c) => c.metodo === 'chamarTool')).toHaveLength(1);
      expect(logs.some((l) => l.startsWith(esperado.startsWith('Resultado') ? 'mcp.resultado_desconhecido' : 'mcp.falha'))).toBe(true);
    }
  });

  it('falha ao ler a politica -> FAILED sem chamar reservar_sala', async () => {
    const { s, chamadas } = servico(padrao, { politica: () => Promise.reject(new ErroMcp('boom')) });
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(chamadas.map((c) => c.metodo)).toEqual(['lerVersaoPolitica']);
  });

  it('deterministico: o mesmo pedido produz a mesma pausa', async () => {
    const { s } = servico(() => pausa(['sala-mirante']));
    const p = 'reservar sala=sala-porao inicio=2026-11-03T09:00:00-03:00 fim=2026-11-03T10:00:00-03:00 responsavel=Doc';
    const a = await s.enviarMensagem(pedido(p), {});
    const b = await s.enviarMensagem(pedido(p), {});
    expect(a.id).not.toBe(b.id);
    expect(textoStatus(a)).toBe(textoStatus(b));
    expect(textoStatus(a)).toBe('alternativas: sala-mirante');
  });

  it('contextId do cliente e reaproveitado numa Task nova', async () => {
    const { s } = servico(padrao);
    const msg = reservar('sala-porao', '09:00', '10:00');
    const t = await s.enviarMensagem({ message: { ...msg.message, contextId: 'ctx-do-cliente' } }, {});
    expect(t.contextId).toBe('ctx-do-cliente');
  });

  it('GetTask durante o processamento mostra WORKING; resposta e snapshot', async () => {
    let liberar!: (r: ResultadoTool) => void;
    const { s } = servico(() => new Promise<ResultadoTool>((r) => (liberar = r)));
    const p = s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    await new Promise((r) => setTimeout(r, 0));
    const id = 'task-000000000001';
    expect(s.obterTarefa(id).status.state).toBe('TASK_STATE_WORKING');
    liberar(reservado({ inicio: h('09:00'), fim: h('10:00'), responsavel: 'Marty' }, 'sala-porao'));
    const t = await p;
    expect(t.status.state).toBe('TASK_STATE_COMPLETED');
  });
});

describe('roteamento de continuacao', () => {
  it('taskId desconhecido -> ErroA2A taskNotFound (SendMessage e GetTask)', async () => {
    const { s } = servico(padrao);
    const e = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: 'task-nao-existe' }), {}).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroA2A);
    expect((e as ErroA2A).codigo).toBe(CODIGOS_A2A.taskNotFound);
    expect(() => s.obterTarefa('task-nao-existe')).toThrow(ErroA2A);
  });

  it('Task terminal -> ErroA2A unsupportedOperation, Task inalterada', async () => {
    const { s, chamadas } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    const antes = chamadas.length;
    const e = await s.enviarMensagem(pedido('escolha=sala-mirante', { taskId: t.id }), {}).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroA2A);
    expect((e as ErroA2A).codigo).toBe(CODIGOS_A2A.unsupportedOperation);
    expect(s.obterTarefa(t.id)).toEqual(t);
    expect(chamadas).toHaveLength(antes);
  });

  it('contextId diferente do da Task -> ErroA2A invalidParams; Task segue pausada, sem chamar o MCP', async () => {
    const { s, chamadas } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    expect(t.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    const antes = chamadas.length;
    const e = await s
      .enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id, contextId: 'ctx-de-outra-conversa' }), {})
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroA2A);
    expect((e as ErroA2A).codigo).toBe(CODIGOS_A2A.invalidParams);
    expect((e as ErroA2A).message).toBe(`contextId nao corresponde ao da Task ${t.id}`);
    expect(s.obterTarefa(t.id)).toEqual(t);
    expect(chamadas).toHaveLength(antes);
    // a mesma escolha sem contextId (como o validador envia) ou com o contextId da Task conclui
    const ok = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id, contextId: t.contextId }), {});
    expect(ok.status.state).toBe('TASK_STATE_COMPLETED');
  });

  it('continuacao sem contextId e aceita (vale o da Task)', async () => {
    const { s } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-mirante', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_COMPLETED');
    expect(r.contextId).toBe(t.contextId);
  });
});

describe('continuacao (MRTR)', () => {
  async function pausada() {
    const ctx = servico(padrao);
    const t = await ctx.s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), { traceparent: TRACEPARENT });
    return { ...ctx, t };
  }

  it('escolha fora do enum: continua pausada, repete a lista, sem chamar o MCP', async () => {
    const { s, chamadas, t } = await pausada();
    const antes = chamadas.length;
    for (const texto of ['escolha=sala-aquario', 'bla bla', `reservar sala=sala-porao inicio=${h('09:00')} fim=${h('10:00')} responsavel=X`]) {
      const r = await s.enviarMensagem(pedido(texto, { taskId: t.id }), {});
      expect(r.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      expect(textoStatus(r)).toBe('alternativas: sala-fusca, sala-mirante');
    }
    expect(chamadas).toHaveLength(antes);
    // ainda da para concluir com o mesmo pendente
    const fim = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(fim.status.state).toBe('TASK_STATE_COMPLETED');
  });

  it('accept -> COMPLETED na sala escolhida; retry com mesma chave, args originais e requestState byte a byte', async () => {
    const { s, chamadas, t } = await pausada();
    const msg = pedido('escolha=sala-fusca', { taskId: t.id });
    const r = await s.enviarMensagem(msg, { traceparent: TRACEPARENT });
    expect(r.status.state).toBe('TASK_STATE_COMPLETED');
    expect(JSON.parse(r.artifacts[0]!.parts[0]!.text)).toMatchObject({ sala: 'sala-fusca', reserva: 'res-0005', politica: '2026-11-01' });
    const retry = chamadas.at(-1)!;
    expect(retry).toMatchObject({
      metodo: 'retomarTool',
      nome: 'reservar_sala',
      argumentos: { sala: 'sala-garagem', inicio: h('14:00'), fim: h('15:00'), responsavel: 'Marty' },
      chave: 'k-sala',
      resposta: { action: 'accept', content: { sala: 'sala-fusca' } },
    });
    expect(retry.requestState).toBe(SENTINELA);
    expect(chamadas.filter((c) => c.metodo === 'lerVersaoPolitica')).toHaveLength(1);
    // history: usuario, pausa, escolha (como enviada, com taskId), confirmacao
    expect(r.history.map((m) => m.role)).toEqual(['ROLE_USER', 'ROLE_AGENT', 'ROLE_USER', 'ROLE_AGENT']);
    expect(r.history[2]).toEqual({ messageId: msg.message.messageId, role: 'ROLE_USER', parts: [{ text: 'escolha=sala-fusca' }], taskId: t.id });
    expect(JSON.stringify(r)).not.toContain(SENTINELA.slice(0, 40));
  });

  it('recusar -> decline -> CANCELED', async () => {
    const { s, chamadas, t } = await pausada();
    const r = await s.enviarMensagem(pedido('escolha=recusar', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_CANCELED');
    expect(r.artifacts).toEqual([]);
    expect(chamadas.at(-1)).toMatchObject({ metodo: 'retomarTool', chave: 'k-sala', resposta: { action: 'decline' }, requestState: SENTINELA });
  });

  it('retry com isError -> FAILED com o texto da tool', async () => {
    const { s } = servico((c) => (c.metodo === 'retomarTool' ? erroTool('Sala ocupada no intervalo') : pausa(['sala-fusca'])));
    const p = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: p.id }), {});
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe('Sala ocupada no intervalo');
    expect(r.history.at(-1)).toEqual(r.status.message);
  });

  it('retry que volta input_required troca o pendente', async () => {
    let n = 0;
    const { s, chamadas } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca', 'sala-mirante'], 'RS-1', 'k1');
      n += 1;
      return n === 1 ? pausa(['sala-mirante'], 'RS-2', 'k2') : reservado(c.argumentos ?? {}, 'sala-mirante');
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r1 = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r1.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(r1)).toBe('alternativas: sala-mirante');
    const r2 = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r2.status.state).toBe('TASK_STATE_INPUT_REQUIRED'); // fusca saiu do enum
    const r3 = await s.enviarMensagem(pedido('escolha=sala-mirante', { taskId: t.id }), {});
    expect(r3.status.state).toBe('TASK_STATE_COMPLETED');
    expect(chamadas.filter((c) => c.metodo === 'retomarTool').map((c) => [c.chave, c.requestState])).toEqual([
      ['k1', 'RS-1'],
      ['k2', 'RS-2'],
    ]);
  });

  it('ErroMcp no retry -> FAILED generico, sem novo retry, requestState fora do log', async () => {
    const { s, chamadas, logs } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca']);
      throw new ErroMcp(`estado ${SENTINELA} expirado`, -32602);
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe('Falha ao processar o pedido no servidor MCP');
    expect(chamadas.filter((c) => c.metodo === 'retomarTool')).toHaveLength(1);
    expect(logs.join('\n')).not.toContain(SENTINELA);
    expect(logs.join('\n')).toContain('-32602');
  });

  // Erro JSON-RPC so prova que nada foi reservado se o SDK do servidor o emite ANTES do handler
  // da tool (CODIGOS_PRE_EXECUCAO em mcp/contrato.ts); o resto e ambiguo.
  const GENERICA = 'Falha ao processar o pedido no servidor MCP';
  const DESCONHECIDO = 'Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao';
  const casosCodigo: [string, number, string, string][] = [
    ['-32602 (requestState invalido)', -32602, 'Invalid or expired requestState', GENERICA],
    ['-32020 (header divergente)', -32020, 'Bad Request: the request headers and body disagree', GENERICA],
    ['-32021 (capability ausente)', -32021, 'Cannot request input', GENERICA],
    ['-32601 (metodo inexistente)', -32601, 'Method not found', GENERICA],
    ['-32603 (erro interno)', -32603, 'Internal error', DESCONHECIDO],
    ['-32000 (codigo do servidor)', -32000, 'Server error', DESCONHECIDO],
    ['-32602 pos-handler (resultado invalido)', -32602, 'Invalid tools/call result: x', DESCONHECIDO],
  ];

  it.each(casosCodigo)('codigo JSON-RPC na chamada inicial: %s', async (_nome, codigo, msg, esperado) => {
    const { s, chamadas } = servico(() => {
      throw new ErroMcp(`${msg} ${SENTINELA}`, codigo);
    });
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toBe(esperado);
    expect(JSON.stringify(t)).not.toContain(SENTINELA);
    expect(chamadas.filter((c) => c.metodo === 'chamarTool')).toHaveLength(1);
  });

  it.each(casosCodigo)('codigo JSON-RPC no retry: %s', async (_nome, codigo, msg, esperado) => {
    const { s, chamadas, logs } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca']);
      throw new ErroMcp(`${msg} ${SENTINELA}`, codigo);
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe(esperado);
    expect(JSON.stringify(r)).not.toContain(SENTINELA);
    expect(logs.join('\n')).not.toContain(SENTINELA);
    expect(chamadas.filter((c) => c.metodo === 'retomarTool')).toHaveLength(1);
    expect(logs.some((l) => l.startsWith(esperado === GENERICA ? 'mcp.falha' : 'mcp.resultado_desconhecido'))).toBe(true);
  });

  it('duas Tasks pausadas, retomadas em ordem intercalada, usam cada uma o seu requestState', async () => {
    const { s, chamadas } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-mirante'], `RS-${String(c.argumentos?.responsavel)}`, `k-${String(c.argumentos?.responsavel)}`);
      return reservado(c.argumentos ?? {}, 'sala-mirante', `res-${String(c.argumentos?.responsavel)}`);
    });
    const a = await s.enviarMensagem(reservar('sala-fusca', '16:00', '17:00', 'Lorraine'), {});
    const b = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00', 'George'), {});
    const rb = await s.enviarMensagem(pedido('escolha=sala-mirante', { taskId: b.id }), {});
    const ra = await s.enviarMensagem(pedido('escolha=sala-mirante', { taskId: a.id }), {});
    const ja = JSON.parse(ra.artifacts[0]!.parts[0]!.text) as Record<string, string>;
    const jb = JSON.parse(rb.artifacts[0]!.parts[0]!.text) as Record<string, string>;
    expect([ja.reserva, ja.inicio]).toEqual(['res-Lorraine', h('16:00')]);
    expect([jb.reserva, jb.inicio]).toEqual(['res-George', h('14:00')]);
    const retries = chamadas.filter((c) => c.metodo === 'retomarTool');
    expect(retries.map((c) => [c.chave, c.requestState, c.argumentos?.responsavel])).toEqual([
      ['k-George', 'RS-George', 'George'],
      ['k-Lorraine', 'RS-Lorraine', 'Lorraine'],
    ]);
  });

  it('continuacao dupla concorrente: so a primeira usa o pendente, a segunda e recusada', async () => {
    let liberar!: (r: ResultadoTool) => void;
    const { s, chamadas } = servico((c) =>
      c.metodo === 'chamarTool' ? pausa(['sala-fusca', 'sala-mirante']) : new Promise<ResultadoTool>((r) => (liberar = r)),
    );
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const p1 = s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    const p2 = s.enviarMensagem(pedido('escolha=sala-mirante', { taskId: t.id }), {}).catch((x: unknown) => x);
    const e = await p2;
    expect(e).toBeInstanceOf(ErroA2A);
    expect((e as ErroA2A).codigo).toBe(CODIGOS_A2A.unsupportedOperation);
    expect(s.obterTarefa(t.id).status.state).toBe('TASK_STATE_WORKING');
    liberar(reservado({ inicio: h('14:00'), fim: h('15:00'), responsavel: 'Marty' }, 'sala-fusca'));
    const r1 = await p1;
    expect(r1.status.state).toBe('TASK_STATE_COMPLETED');
    expect(chamadas.filter((c) => c.metodo === 'retomarTool')).toHaveLength(1);
  });
});

describe('continuacao: MCP inalcancavel, request comprovadamente nao enviado', () => {
  const transporte = () => new ErroMcp(`Falha MCP em tools/call reservar_sala: fetch failed ECONNREFUSED ${SENTINELA}`, undefined, true);

  it('volta para INPUT_REQUIRED com a mesma linha de alternativas e o mesmo pendente; reenviar a escolha conclui', async () => {
    let fora = true;
    const { s, chamadas, logs } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca', 'sala-mirante']);
      if (fora) throw transporte();
      return reservado(c.argumentos ?? {}, 'sala-fusca');
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), { traceparent: TRACEPARENT });
    const r1 = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r1.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(r1)).toBe(textoStatus(t));
    expect(textoStatus(r1)).toBe('alternativas: sala-fusca, sala-mirante');
    expect(r1.history.at(-1)).toEqual(r1.status.message);
    // a escolha aparece uma vez so no history (sai e volta pelo caminho da escolha invalida)
    const escolhas = r1.history.filter((m) => m.parts.some((p) => p.text === 'escolha=sala-fusca'));
    expect(escolhas).toHaveLength(1);
    for (const corpo of [JSON.stringify(r1), logs.join('\n')]) expect(corpo).not.toContain(SENTINELA);
    expect(logs.some((l) => l.startsWith('mcp.indisponivel'))).toBe(true);

    fora = false;
    const r2 = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r2.status.state).toBe('TASK_STATE_COMPLETED');
    const retries = chamadas.filter((c) => c.metodo === 'retomarTool');
    expect(retries).toHaveLength(2); // nenhum retry automatico
    expect(retries.map((c) => [c.chave, c.requestState])).toEqual([
      ['k-sala', SENTINELA],
      ['k-sala', SENTINELA],
    ]);
  });

  it('recusar com MCP fora do ar tambem volta a pausa (decline pode ser reenviado)', async () => {
    const { s } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-mirante']);
      throw transporte();
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=recusar', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(r)).toBe('alternativas: sala-mirante');
  });

  it('continuacao concorrente ainda e recusada enquanto a primeira esta no ar, mesmo que ela falhe por transporte', async () => {
    let falhar!: () => void;
    const { s } = servico((c) =>
      c.metodo === 'chamarTool'
        ? pausa(['sala-fusca', 'sala-mirante'])
        : new Promise<ResultadoTool>((_r, rej) => (falhar = () => rej(transporte()))),
    );
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const p1 = s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    const e = await s.enviarMensagem(pedido('escolha=sala-mirante', { taskId: t.id }), {}).catch((x: unknown) => x);
    expect((e as ErroA2A).codigo).toBe(CODIGOS_A2A.unsupportedOperation);
    falhar();
    expect((await p1).status.state).toBe('TASK_STATE_INPUT_REQUIRED');
  });

});

describe('continuacao: falha ambigua (o servidor pode ter processado) -> FAILED, sem retry', () => {
  const DESCONHECIDO = 'Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao';

  it.each([
    ['socket derrubado apos o envio', `Falha MCP em tools/call reservar_sala: fetch failed ECONNRESET ${SENTINELA}`],
    ['timeout', `Falha MCP em tools/call reservar_sala: Request timed out ${SENTINELA}`],
    ['HTTP 500/502', `Falha MCP em tools/call reservar_sala: Error POSTing to endpoint: ${SENTINELA}`],
    ['resposta malformada', 'Resultado malformado de tools/call: content ausente'],
  ])('%s -> FAILED com a mensagem exata, pendente limpo, uma unica chamada', async (_nome, detalhe) => {
    for (const escolha of ['escolha=sala-fusca', 'escolha=recusar']) {
      const { s, chamadas, logs } = servico((c) => {
        if (c.metodo === 'chamarTool') return pausa(['sala-fusca', 'sala-mirante']);
        throw new ErroMcp(detalhe, undefined, false);
      });
      const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
      const r = await s.enviarMensagem(pedido(escolha, { taskId: t.id }), {});
      expect(r.status.state).toBe('TASK_STATE_FAILED');
      expect(textoStatus(r)).toBe(DESCONHECIDO);
      expect(r.history.at(-1)).toEqual(r.status.message);
      for (const corpo of [JSON.stringify(r), JSON.stringify(s.obterTarefa(t.id)), logs.join('\n')]) {
        expect(corpo).not.toContain(SENTINELA);
      }
      expect(logs.some((l) => l.startsWith('mcp.resultado_desconhecido'))).toBe(true);
      // terminal: o pendente foi descartado; uma nova escolha e recusada e nao chama o MCP
      const e = await s.enviarMensagem(pedido(escolha, { taskId: t.id }), {}).catch((x: unknown) => x);
      expect((e as ErroA2A).codigo).toBe(CODIGOS_A2A.unsupportedOperation);
      expect(chamadas.filter((c) => c.metodo === 'retomarTool')).toHaveLength(1);
    }
  });

  it('erro qualquer (nao ErroMcp) no retry tambem e ambiguo', async () => {
    const { s } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca']);
      throw new Error('inesperado');
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe(DESCONHECIDO);
  });
});

describe('erro de protocolo antes do envio (tools/list da descoberta): nada enviado -> FAILED generico', () => {
  const GENERICA = 'Falha ao processar o pedido no servidor MCP';
  const descobertaFalhou = () => new ErroMcp(`Internal error ${SENTINELA}`, -32603, true);

  it('Task nova -> FAILED generico (nao "resultado desconhecido")', async () => {
    const { s, logs } = servico(() => {
      throw descobertaFalhou();
    });
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toBe(GENERICA);
    expect(logs.some((l) => l.startsWith('mcp.falha'))).toBe(true);
  });

  it('continuacao -> FAILED generico, sem devolver a pausa', async () => {
    const { s } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca']);
      throw descobertaFalhou();
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe(GENERICA);
    expect(JSON.stringify(r)).not.toContain(SENTINELA);
  });
});

describe('tool nao anunciada em tools/list: definitivo, nada enviado -> FAILED generico', () => {
  const GENERICA = 'Falha ao processar o pedido no servidor MCP';
  const naoAnunciada = () => new ErroMcp('Tool reservar_sala nao anunciada pelo servidor MCP em tools/list', undefined, true, true);

  it('Task nova -> FAILED com a mensagem generica (nao "resultado desconhecido")', async () => {
    const { s, chamadas, logs } = servico(() => {
      throw naoAnunciada();
    });
    const t = await s.enviarMensagem(reservar('sala-porao', '09:00', '10:00'), {});
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toBe(GENERICA);
    expect(chamadas.filter((c) => c.metodo === 'chamarTool')).toHaveLength(1);
    expect(logs.some((l) => l.startsWith('mcp.falha'))).toBe(true);
  });

  it('continuacao -> FAILED com a mensagem generica, sem devolver a pausa (nao entra em laco)', async () => {
    const { s, chamadas } = servico((c) => {
      if (c.metodo === 'chamarTool') return pausa(['sala-fusca', 'sala-mirante']);
      throw naoAnunciada();
    });
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    const r = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe(GENERICA);
    expect(r.history.at(-1)).toEqual(r.status.message);
    const e = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {}).catch((x: unknown) => x);
    expect((e as ErroA2A).codigo).toBe(CODIGOS_A2A.unsupportedOperation);
    expect(chamadas.filter((c) => c.metodo === 'retomarTool')).toHaveLength(1);
  });
});

describe('recusa (decline): so CANCELED com reservado=false', () => {
  async function recusarCom(resultado: ResultadoTool) {
    const { s } = servico((c) => (c.metodo === 'chamarTool' ? pausa(['sala-fusca']) : resultado));
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    return s.enviarMensagem(pedido('escolha=recusar', { taskId: t.id }), {});
  }

  it('reservado=false -> CANCELED', async () => {
    expect((await recusarCom(recusado)).status.state).toBe('TASK_STATE_CANCELED');
  });

  const inesperados: [string, ResultadoTool][] = [
    ['reservado=true', reservado({}, 'sala-fusca')],
    ['sem structuredContent', { tipo: 'completo', isError: false, texto: 'ok' }],
    ['reservado ausente', { tipo: 'completo', isError: false, texto: '{}', estruturado: { motivo: 'x' } }],
  ];
  it.each(inesperados)('%s -> FAILED com mensagem generica', async (_nome, resultado) => {
    const r = await recusarCom(resultado);
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe('Resposta inesperada do servidor MCP');
  });

  it('isError -> FAILED com o texto da tool', async () => {
    const r = await recusarCom(erroTool('Sala ocupada no intervalo'));
    expect(r.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(r)).toBe('Sala ocupada no intervalo');
  });
});

describe('history limitado em escolhas invalidas repetidas', () => {
  it('muitas escolhas invalidas: status repete a lista, history para de crescer, Task ainda conclui', async () => {
    const { s } = servico(padrao);
    const t = await s.enviarMensagem(reservar('sala-garagem', '14:00', '15:00'), {});
    let r = t;
    for (let i = 0; i < 50; i++) {
      r = await s.enviarMensagem(pedido(`escolha=sala-${i}`, { taskId: t.id }), {});
      expect(r.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      expect(textoStatus(r)).toBe('alternativas: sala-fusca, sala-mirante');
    }
    // pedido + pausa + no maximo LIMITE trocas invalidas registradas
    expect(r.history).toHaveLength(2 + 2 * LIMITE_REPETICOES_NO_HISTORICO);
    const fim = await s.enviarMensagem(pedido('escolha=sala-fusca', { taskId: t.id }), {});
    expect(fim.status.state).toBe('TASK_STATE_COMPLETED');
    // a escolha valida e a confirmacao sempre entram no history
    expect(fim.history.at(-2)?.parts[0]?.text).toBe('escolha=sala-fusca');
    expect(fim.history.at(-1)).toEqual(fim.status.message);
  });
});
