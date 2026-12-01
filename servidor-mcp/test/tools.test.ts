import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErroDominio, MENSAGENS, type ServicoSalas } from '../src/domain/contrato.js';
import { MENSAGEM_CONFLITO_PENDENTE } from '../src/tools/conflito-reserva.js';
import {
  chamarMcp,
  chamarTool,
  RESERVA_EXISTENTE,
  SALAS,
  servicoFalso,
  subirServidor,
  texto,
  type RespostaMcp,
  type ServidorDeTeste,
} from './server-helpers.js';

let servidor: ServidorDeTeste | undefined;
afterEach(async () => {
  await servidor?.fechar();
  servidor = undefined;
});

async function com(servico: ServicoSalas): Promise<string> {
  servidor = await subirServidor(servico);
  return servidor.url;
}

function esperaJsonIgualAoEstruturado(r: RespostaMcp): void {
  const result = r.corpo.result;
  expect(result?.isError).toBeFalsy();
  expect(result?.content).toHaveLength(1);
  expect(result?.structuredContent).toBeDefined();
  expect(JSON.parse(texto(r))).toEqual(result?.structuredContent);
}

const INTERVALO = { sala: 'sala-aquario', inicio: '2026-11-03T09:00:00-03:00', fim: '2026-11-03T10:00:00-03:00' };

describe('tools/list', () => {
  it('lista as tres tools, todas com inputSchema de objeto e outputSchema', async () => {
    const url = await com(servicoFalso());
    const r = await chamarMcp(url, 'tools/list', {});
    const tools = (r.corpo.result?.['tools'] ?? []) as { name: string; inputSchema: { type: string }; outputSchema?: unknown }[];
    expect(tools.map((t) => t.name).sort()).toEqual(['consultar_disponibilidade', 'listar_salas', 'reservar_sala']);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema).toBeDefined();
    }
  });
});

describe('listar_salas', () => {
  it('devolve { salas } em structuredContent e o mesmo JSON no texto', async () => {
    const url = await com(servicoFalso());
    const r = await chamarTool(url, 'listar_salas', {});
    esperaJsonIgualAoEstruturado(r);
    expect(r.corpo.result?.structuredContent).toEqual({ salas: SALAS });
    expect(r.corpo.result?.['resultType']).toBe('complete');
  });
});

describe('consultar_disponibilidade', () => {
  it('livre: { sala, livre: true, conflitos: [] }', async () => {
    const consultar = vi.fn<ServicoSalas['consultarDisponibilidade']>(() => ({ livre: true, conflitos: [] }));
    const url = await com(servicoFalso({ consultarDisponibilidade: consultar }));
    const r = await chamarTool(url, 'consultar_disponibilidade', INTERVALO);
    esperaJsonIgualAoEstruturado(r);
    expect(r.corpo.result?.structuredContent).toEqual({ sala: 'sala-aquario', livre: true, conflitos: [] });
    expect(consultar).toHaveBeenCalledWith(INTERVALO);
  });

  it('ocupada: lista os conflitos sem o campo sala', async () => {
    const url = await com(
      servicoFalso({ consultarDisponibilidade: () => ({ livre: false, conflitos: [RESERVA_EXISTENTE] }) }),
    );
    const r = await chamarTool(url, 'consultar_disponibilidade', INTERVALO);
    esperaJsonIgualAoEstruturado(r);
    expect(r.corpo.result?.structuredContent).toEqual({
      sala: 'sala-aquario',
      livre: false,
      conflitos: [{ id: 'res-0001', inicio: RESERVA_EXISTENTE.inicio, fim: RESERVA_EXISTENTE.fim, responsavel: 'Marty' }],
    });
  });

  it.each([MENSAGENS.foraDaJanela, MENSAGENS.duracao, MENSAGENS.intervalo, MENSAGENS.salaInexistente('sala-x')])(
    'ErroDominio vira isError com a mensagem exata: %s',
    async (mensagem) => {
      const url = await com(
        servicoFalso({
          consultarDisponibilidade: () => {
            throw new ErroDominio(mensagem);
          },
        }),
      );
      const r = await chamarTool(url, 'consultar_disponibilidade', INTERVALO);
      expect(r.status).toBe(200);
      expect(r.corpo.result?.isError).toBe(true);
      expect(texto(r)).toBe(mensagem);
      expect(r.corpo.result?.structuredContent).toBeUndefined();
    },
  );

  it('argumentos ausentes sao recusados sem chamar o dominio', async () => {
    const consultar = vi.fn<ServicoSalas['consultarDisponibilidade']>();
    const url = await com(servicoFalso({ consultarDisponibilidade: consultar }));
    const r = await chamarTool(url, 'consultar_disponibilidade', { sala: 'sala-aquario' });
    expect(r.corpo.result?.isError ?? r.corpo.error).toBeTruthy();
    expect(consultar).not.toHaveBeenCalled();
  });
});

describe('reservar_sala', () => {
  const PEDIDO = { ...INTERVALO, responsavel: 'Doc' };

  it('criada: structuredContent no formato do contrato, com a versao da politica', async () => {
    const reservar = vi.fn<ServicoSalas['reservar']>((p) => ({ tipo: 'criada', reserva: { id: 'res-0003', ...p } }));
    const url = await com(servicoFalso({ reservar }));
    const r = await chamarTool(url, 'reservar_sala', PEDIDO);
    esperaJsonIgualAoEstruturado(r);
    expect(r.corpo.result?.structuredContent).toEqual({
      reserva: 'res-0003',
      reservado: true,
      sala: 'sala-aquario',
      inicio: '2026-11-03T09:00:00-03:00',
      fim: '2026-11-03T10:00:00-03:00',
      responsavel: 'Doc',
      politica: '2026-11-01',
      motivo: null,
    });
    expect(reservar).toHaveBeenCalledWith(PEDIDO);
  });

  it.each([MENSAGENS.salaInexistente('sala-delorean'), MENSAGENS.semAlternativa, MENSAGENS.duracao])(
    'ErroDominio vira isError com a mensagem exata: %s',
    async (mensagem) => {
      const url = await com(
        servicoFalso({
          reservar: () => {
            throw new ErroDominio(mensagem);
          },
        }),
      );
      const r = await chamarTool(url, 'reservar_sala', PEDIDO);
      expect(r.corpo.result?.isError).toBe(true);
      expect(texto(r)).toContain(mensagem);
    },
  );

  it('conflito (fase 02): isError pendente fase 03, citando as alternativas', async () => {
    const url = await com(
      servicoFalso({ reservar: () => ({ tipo: 'conflito', alternativas: ['sala-fusca', 'sala-mirante'] }) }),
    );
    const r = await chamarTool(url, 'reservar_sala', PEDIDO);
    expect(r.corpo.result?.isError).toBe(true);
    expect(texto(r)).toContain(MENSAGEM_CONFLITO_PENDENTE);
    expect(texto(r)).toContain('sala-fusca, sala-mirante');
  });

  it('erro inesperado do dominio nao derruba o servidor: isError generico', async () => {
    const url = await com(
      servicoFalso({
        reservar: () => {
          throw new Error('falha interna');
        },
      }),
    );
    const r = await chamarTool(url, 'reservar_sala', PEDIDO);
    expect(r.corpo.result?.isError).toBe(true);
    const depois = await chamarTool(url, 'listar_salas', {});
    expect(depois.corpo.result?.isError).toBeFalsy();
  });
});
