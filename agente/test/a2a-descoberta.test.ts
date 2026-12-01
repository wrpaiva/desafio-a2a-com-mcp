/**
 * Descoberta MCP no boot: tools/list sem traceparent, retry com backoff, e SendMessage
 * esperando a tentativa em andamento.
 */
import { describe, expect, it } from 'vitest';
import { iniciarDescobertaMcp, servicoAposDescoberta } from '../src/a2a/descoberta.js';
import { ErroMcp, type ClienteMcp, type ContextoChamada } from '../src/mcp/contrato.js';
import type { ServicoAgente, Tarefa } from '../src/task/contrato.js';

function clienteFalso(falhasAntes: number): ClienteMcp & { chamadas: (ContextoChamada | undefined)[] } {
  const chamadas: (ContextoChamada | undefined)[] = [];
  return {
    chamadas,
    descobrirTools(ctx) {
      chamadas.push(ctx);
      if (chamadas.length <= falhasAntes) return Promise.reject(new ErroMcp('Falha MCP em conexao: fetch failed'));
      return Promise.resolve(['listar_salas', 'reservar_sala']);
    },
    lerVersaoPolitica: () => Promise.reject(new Error('nao usado')),
    chamarTool: () => Promise.reject(new Error('nao usado')),
    retomarTool: () => Promise.reject(new Error('nao usado')),
  };
}

describe('iniciarDescobertaMcp', () => {
  it('descobre uma vez no boot, sem traceparent', async () => {
    const cliente = clienteFalso(0);
    const logs: string[] = [];
    const d = iniciarDescobertaMcp({ clienteMcp: cliente, log: (e) => logs.push(e) });
    await expect(d.concluida).resolves.toBe(true);
    expect(cliente.chamadas).toEqual([undefined]);
    expect(logs).toEqual(['mcp.descoberta.ok']);
  });

  it('MCP fora do ar: tenta de novo com backoff, sem lancar, ate conseguir', async () => {
    const cliente = clienteFalso(3);
    const logs: string[] = [];
    const d = iniciarDescobertaMcp({ clienteMcp: cliente, log: (e) => logs.push(e), atrasoInicialMs: 1, atrasoMaximoMs: 4 });
    await expect(d.concluida).resolves.toBe(true);
    expect(cliente.chamadas).toHaveLength(4);
    expect(logs).toEqual(['mcp.descoberta.falha', 'mcp.descoberta.falha', 'mcp.descoberta.falha', 'mcp.descoberta.ok']);
  });

  it('abortar interrompe as tentativas', async () => {
    const cliente = clienteFalso(Number.POSITIVE_INFINITY);
    const ac = new AbortController();
    const d = iniciarDescobertaMcp({ clienteMcp: cliente, log: () => undefined, sinal: ac.signal, atrasoInicialMs: 10_000 });
    await d.aguardarTentativa();
    ac.abort();
    await expect(d.concluida).resolves.toBe(false);
    expect(cliente.chamadas).toHaveLength(1);
  });

  it('SendMessage espera a tentativa em andamento antes de chegar ao nucleo', async () => {
    let liberar!: () => void;
    const ordem: string[] = [];
    const cliente: ClienteMcp = {
      ...clienteFalso(0),
      descobrirTools: () =>
        new Promise((r) => {
          liberar = () => {
            ordem.push('descoberta');
            r(['reservar_sala']);
          };
        }),
    };
    const tarefa = { id: 't' } as unknown as Tarefa;
    const nucleo: ServicoAgente = {
      enviarMensagem: () => {
        ordem.push('nucleo');
        return Promise.resolve(tarefa);
      },
      obterTarefa: () => tarefa,
    };
    const d = iniciarDescobertaMcp({ clienteMcp: cliente, log: () => undefined });
    const servico = servicoAposDescoberta(nucleo, d);
    const p = servico.enviarMensagem({ message: { messageId: 'm', role: 'ROLE_USER', parts: [] } }, {});
    await Promise.resolve();
    expect(ordem).toEqual([]);
    liberar();
    await expect(p).resolves.toBe(tarefa);
    expect(ordem).toEqual(['descoberta', 'nucleo']);
    expect(servico.obterTarefa('t')).toBe(tarefa);
  });

  function nucleoQueRegistra(ordem: string[]): ServicoAgente {
    const tarefa = { id: 't' } as unknown as Tarefa;
    return {
      enviarMensagem: () => {
        ordem.push('nucleo');
        return Promise.resolve(tarefa);
      },
      obterTarefa: () => tarefa,
    };
  }
  const msg = { message: { messageId: 'm', role: 'ROLE_USER' as const, parts: [] } };

  it('SendMessage durante o backoff acorda a descoberta e espera UMA tentativa antes do nucleo', async () => {
    const ordem: string[] = [];
    const base = clienteFalso(1); // 1a tentativa (boot) falha; a 2a funciona
    const cliente: ClienteMcp = {
      ...base,
      descobrirTools: (ctx) =>
        base.descobrirTools(ctx).then((r) => {
          ordem.push('descoberta');
          return r;
        }),
    };
    const d = iniciarDescobertaMcp({ clienteMcp: cliente, log: () => undefined, atrasoInicialMs: 60_000 });
    await d.aguardarTentativa(); // boot falhou; laco dormindo 60 s
    await new Promise((r) => setTimeout(r, 0));
    const inicio = Date.now();
    await servicoAposDescoberta(nucleoQueRegistra(ordem), d).enviarMensagem(msg, {});
    expect(Date.now() - inicio).toBeLessThan(5000);
    expect(ordem).toEqual(['descoberta', 'nucleo']);
    expect(base.chamadas).toEqual([undefined, undefined]); // sem traceparent
    await expect(d.concluida).resolves.toBe(true);
  });

  it('MCP ainda fora: uma tentativa so, e a Task segue para o nucleo (sem travar)', async () => {
    const ordem: string[] = [];
    const ac = new AbortController();
    const cliente = clienteFalso(Number.POSITIVE_INFINITY);
    const d = iniciarDescobertaMcp({ clienteMcp: cliente, log: () => undefined, atrasoInicialMs: 60_000, sinal: ac.signal });
    await d.aguardarTentativa();
    await new Promise((r) => setTimeout(r, 0));
    await servicoAposDescoberta(nucleoQueRegistra(ordem), d).enviarMensagem(msg, {});
    expect(ordem).toEqual(['nucleo']);
    expect(cliente.chamadas).toHaveLength(2);
    ac.abort();
    await expect(d.concluida).resolves.toBe(false);
  });

  it('descoberta ja concluida: nenhuma tentativa extra', async () => {
    const ordem: string[] = [];
    const cliente = clienteFalso(0);
    const d = iniciarDescobertaMcp({ clienteMcp: cliente, log: () => undefined });
    await d.concluida;
    await servicoAposDescoberta(nucleoQueRegistra(ordem), d).enviarMensagem(msg, {});
    expect(cliente.chamadas).toHaveLength(1);
    expect(ordem).toEqual(['nucleo']);
  });
});
