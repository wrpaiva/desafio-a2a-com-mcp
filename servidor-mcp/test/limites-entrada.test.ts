/**
 * Limites de tamanho das strings de entrada (review R5): sem eles, um `responsavel` de
 * megabytes ficava na memoria para sempre e virava um requestState grande demais para
 * voltar no retry (413), deixando a pausa impossivel de concluir.
 *
 * Violacao do schema: o SDK responde `isError: true` com
 * "Input validation error: Invalid arguments for tool <nome>: ..." (nao e -32602).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { criarServicoSalas, MENSAGENS, type ServicoSalas } from '../src/domain/index.js';
import { LIMITES_ENTRADA } from '../src/tools/entrada.js';
import {
  chamarMcp,
  chamarTool,
  servicoFalso,
  subirServidor,
  texto,
  type RespostaMcp,
  type ServidorDeTeste,
} from './server-helpers.js';

const h = (hhmm: string) => `2026-11-03T${hhmm}:00-03:00`;
const PEDIDO = { sala: 'sala-porao', inicio: h('09:00'), fim: h('10:00'), responsavel: 'Doc' };
const INTERVALO = { sala: 'sala-porao', inicio: h('09:00'), fim: h('10:00') };

const servidores: ServidorDeTeste[] = [];
afterEach(async () => {
  await Promise.all(servidores.splice(0).map((s) => s.fechar()));
});

async function subir(servico: ServicoSalas = criarServicoSalas()): Promise<string> {
  const s = await subirServidor(servico);
  servidores.push(s);
  return s.url;
}

function rejeitadoPeloSchema(r: RespostaMcp, tool: string): void {
  expect(r.status).toBe(200);
  expect(r.corpo.result?.isError).toBe(true);
  expect(texto(r)).toContain(`Input validation error: Invalid arguments for tool ${tool}`);
}

describe('limites publicados no tools/list', () => {
  it('reservar_sala e consultar_disponibilidade publicam minLength/maxLength, schema continua objeto', async () => {
    const url = await subir();
    const r = await chamarMcp(url, 'tools/list', {});
    const tools = (r.corpo.result?.['tools'] ?? []) as {
      name: string;
      inputSchema: { type: string; properties: Record<string, { type: string; minLength?: number; maxLength?: number }> };
    }[];
    const porNome = new Map(tools.map((t) => [t.name, t.inputSchema]));
    const reservar = porNome.get('reservar_sala');
    const consultar = porNome.get('consultar_disponibilidade');
    expect(reservar?.type).toBe('object');
    expect(consultar?.type).toBe('object');
    expect(reservar?.properties).toEqual({
      sala: { type: 'string', minLength: 1, maxLength: 64 },
      inicio: { type: 'string', minLength: 1, maxLength: 40 },
      fim: { type: 'string', minLength: 1, maxLength: 40 },
      responsavel: { type: 'string', minLength: 1, maxLength: 200 },
    });
    expect(consultar?.properties).toEqual({
      sala: { type: 'string', minLength: 1, maxLength: 64 },
      inicio: { type: 'string', minLength: 1, maxLength: 40 },
      fim: { type: 'string', minLength: 1, maxLength: 40 },
    });
  });

  it('os valores do enunciado e do validador cabem com folga', () => {
    expect(LIMITES_ENTRADA).toEqual({ sala: 64, horario: 40, responsavel: 200 });
    expect('sala-delorean'.length).toBeLessThan(LIMITES_ENTRADA.sala);
    expect(h('09:00').length).toBeLessThan(LIMITES_ENTRADA.horario);
  });
});

describe('reservar_sala', () => {
  it('responsavel no limite (200) reserva; 201 e vazio sao rejeitados sem chegar ao dominio', async () => {
    const reservar = vi.fn<ServicoSalas['reservar']>((p) => ({ tipo: 'criada', reserva: { id: 'res-0003', ...p } }));
    const url = await subir(servicoFalso({ reservar }));
    const ok = await chamarTool(url, 'reservar_sala', { ...PEDIDO, responsavel: 'r'.repeat(200) });
    expect(ok.corpo.result?.isError).toBeFalsy();
    expect(ok.corpo.result?.structuredContent).toMatchObject({ reservado: true, responsavel: 'r'.repeat(200) });

    rejeitadoPeloSchema(await chamarTool(url, 'reservar_sala', { ...PEDIDO, responsavel: 'r'.repeat(201) }), 'reservar_sala');
    rejeitadoPeloSchema(await chamarTool(url, 'reservar_sala', { ...PEDIDO, responsavel: '' }), 'reservar_sala');
    rejeitadoPeloSchema(
      await chamarTool(url, 'reservar_sala', { ...PEDIDO, responsavel: 'r'.repeat(3 * 1024 * 1024) }),
      'reservar_sala',
    );
    expect(reservar).toHaveBeenCalledTimes(1);
  });

  it('sala no limite (64) chega ao dominio (Sala inexistente: <id>); 65 e vazia sao rejeitadas pelo schema', async () => {
    const url = await subir();
    const s64 = 's'.repeat(64);
    const r = await chamarTool(url, 'reservar_sala', { ...PEDIDO, sala: s64 });
    expect(r.corpo.result?.isError).toBe(true);
    expect(texto(r)).toContain(MENSAGENS.salaInexistente(s64));

    rejeitadoPeloSchema(await chamarTool(url, 'reservar_sala', { ...PEDIDO, sala: 's'.repeat(65) }), 'reservar_sala');
    rejeitadoPeloSchema(await chamarTool(url, 'reservar_sala', { ...PEDIDO, sala: '' }), 'reservar_sala');
  });

  it('inicio/fim no limite (40) chegam ao dominio; 41 e vazios sao rejeitados pelo schema', async () => {
    const url = await subir();
    for (const campo of ['inicio', 'fim'] as const) {
      const r40 = await chamarTool(url, 'reservar_sala', { ...PEDIDO, [campo]: 'x'.repeat(40) });
      expect(r40.corpo.result?.isError).toBe(true);
      expect(texto(r40)).not.toContain('Input validation error');

      rejeitadoPeloSchema(await chamarTool(url, 'reservar_sala', { ...PEDIDO, [campo]: 'x'.repeat(41) }), 'reservar_sala');
      rejeitadoPeloSchema(await chamarTool(url, 'reservar_sala', { ...PEDIDO, [campo]: '' }), 'reservar_sala');
    }
  });

  it('pausa com valores no limite cabe no requestState e o retry conclui', async () => {
    const url = await subir();
    const longo = { ...PEDIDO, sala: 'sala-garagem', inicio: h('14:00'), fim: h('15:00'), responsavel: 'r'.repeat(200) };
    const pausa = await chamarTool(url, 'reservar_sala', longo);
    const result = pausa.corpo.result ?? {};
    expect(result['resultType']).toBe('input_required');
    const chave = Object.keys(result['inputRequests'] as object)[0] ?? '';
    const r = await chamarMcp(
      url,
      'tools/call',
      {
        name: 'reservar_sala',
        arguments: longo,
        inputResponses: { [chave]: { action: 'accept', content: { sala: 'sala-fusca' } } },
        requestState: result['requestState'],
      },
      { nome: 'reservar_sala' },
    );
    expect(r.corpo.result?.structuredContent).toMatchObject({ reservado: true, sala: 'sala-fusca', responsavel: 'r'.repeat(200) });
  });
});

describe('consultar_disponibilidade', () => {
  it('sala 64 chega ao dominio; sala 65, inicio/fim 41 e vazios sao rejeitados pelo schema', async () => {
    const url = await subir();
    const s64 = 's'.repeat(64);
    const r = await chamarTool(url, 'consultar_disponibilidade', { ...INTERVALO, sala: s64 });
    expect(texto(r)).toContain(MENSAGENS.salaInexistente(s64));

    const tool = 'consultar_disponibilidade';
    rejeitadoPeloSchema(await chamarTool(url, tool, { ...INTERVALO, sala: 's'.repeat(65) }), tool);
    rejeitadoPeloSchema(await chamarTool(url, tool, { ...INTERVALO, sala: '' }), tool);
    rejeitadoPeloSchema(await chamarTool(url, tool, { ...INTERVALO, inicio: 'x'.repeat(41) }), tool);
    rejeitadoPeloSchema(await chamarTool(url, tool, { ...INTERVALO, fim: '' }), tool);
  });
});
