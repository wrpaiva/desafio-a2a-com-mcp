/**
 * Integracao do nucleo (criarServicoAgente) com o cliente MCP REAL contra o
 * servidor-mcp/dist/main.js numa porta efemera. Projeto agente-e2e (`npm run test:e2e`).
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarServicoAgente } from '../src/bridge/index.js';
import { criarClienteMcp } from '../src/mcp/cliente.js';
import type { ParamsEnviarMensagem, ServicoAgente, Tarefa } from '../src/task/contrato.js';
import { pararProcesso, subirProcesso, type Processo } from './apoio/processo.js';

const MAIN = fileURLToPath(new URL('../../servidor-mcp/dist/main.js', import.meta.url));
const TEM_BUILD = existsSync(MAIN);

const h = (hora: string) => `2026-11-03T${hora}:00-03:00`;

let msg = 0;
const pedido = (text: string, taskId?: string): ParamsEnviarMensagem => ({
  message: { messageId: `msg-e2e-${++msg}`, role: 'ROLE_USER', parts: [{ text }], ...(taskId ? { taskId } : {}) },
});
const textoStatus = (t: Tarefa) => t.status.message?.parts.map((p) => p.text).join(' ');

describe.skipIf(!TEM_BUILD)('nucleo do agente x servidor-mcp real', () => {
  let servidor: Processo;
  let servico: ServicoAgente;
  const traceId = randomBytes(16).toString('hex');
  const traceparent = `00-${traceId}-${randomBytes(8).toString('hex')}-01`;

  beforeAll(async () => {
    // Pronto = a linha `ouvindo` do proprio filho nesta porta (ver apoio/processo.ts).
    const segredo = randomBytes(32).toString('hex');
    servidor = await subirProcesso({
      main: MAIN,
      env: (porta) => ({ ...process.env, MCP_PORT: String(porta), REQUEST_STATE_SECRET: segredo }),
      pronto: (porta) => `[servidor-mcp] ouvindo em http://localhost:${porta}/`,
    });
    const porta = servidor.porta;
    servico = criarServicoAgente({
      clienteMcp: criarClienteMcp({ url: new URL(`http://127.0.0.1:${porta}/mcp`) }),
      log: () => undefined,
    });
  });

  afterAll(async () => {
    await pararProcesso(servidor);
  });

  it('sala livre -> COMPLETED com artifact reserva e politica; trace propagado', async () => {
    const t = await servico.enviarMensagem(
      pedido(`reservar sala=sala-porao inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc`),
      { traceparent },
    );
    expect(t.status.state).toBe('TASK_STATE_COMPLETED');
    expect(t.artifacts[0]?.name).toBe('reserva');
    expect(JSON.parse(t.artifacts[0]!.parts.map((p) => p.text).join(' '))).toMatchObject({
      sala: 'sala-porao',
      inicio: h('09:00'),
      responsavel: 'Doc',
      politica: '2026-11-01',
    });
    const linhas = servidor.saida().split('\n').filter((l) => l.startsWith('[mcp] ') && l.includes(`traceparent=00-${traceId}-`));
    expect(linhas.length).toBeGreaterThanOrEqual(2);
  });

  it('sala inexistente -> FAILED com a mensagem exata da tool', async () => {
    const t = await servico.enviarMensagem(
      pedido(`reservar sala=sala-delorean inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc`),
      {},
    );
    expect(t.status.state).toBe('TASK_STATE_FAILED');
    expect(textoStatus(t)).toContain('Sala inexistente: sala-delorean');
  });

  it('conflito -> INPUT_REQUIRED -> escolha fora do enum -> accept -> COMPLETED; recusa -> CANCELED', async () => {
    const t = await servico.enviarMensagem(
      pedido(`reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=Marty`),
      { traceparent },
    );
    expect(t.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(textoStatus(t)).toBe('alternativas: sala-fusca, sala-mirante');
    const fora = await servico.enviarMensagem(pedido('escolha=sala-aquario', t.id), {});
    expect(fora.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    const ok = await servico.enviarMensagem(pedido('escolha=sala-fusca', t.id), { traceparent });
    expect(ok.status.state).toBe('TASK_STATE_COMPLETED');
    expect(JSON.parse(ok.artifacts[0]!.parts[0]!.text)).toMatchObject({ sala: 'sala-fusca', politica: '2026-11-01' });

    const c = await servico.enviarMensagem(
      pedido(`reservar sala=sala-garagem inicio=${h('14:30')} fim=${h('15:30')} responsavel=Biff`),
      {},
    );
    expect(textoStatus(c)).toBe('alternativas: sala-mirante');
    const r = await servico.enviarMensagem(pedido('escolha=recusar', c.id), {});
    expect(r.status.state).toBe('TASK_STATE_CANCELED');
  });
});
