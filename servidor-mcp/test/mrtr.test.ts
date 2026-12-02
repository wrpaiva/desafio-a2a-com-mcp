/**
 * MRTR de reservar_sala contra o servidor HTTP real (porta efemera) e o dominio real
 * (dados/ originais): conflito -> input_required, retry, recusa, adulteracao, expiracao,
 * capability ausente, restart com o mesmo segredo.
 */
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { criarServicoSalas, MENSAGENS, type ServicoSalas } from '../src/domain/index.js';
import { TTL_REQUEST_STATE_SEGUNDOS, criarCodecRequestState } from '../src/protocol/request-state.js';
import { CHAVE_ESCOLHA, MENSAGEM_ESCOLHA } from '../src/tools/conflito-reserva.js';
import {
  chamarMcp,
  chamarTool,
  subirServidor,
  texto,
  type OpcoesServidorDeTeste,
  type RespostaMcp,
  type ServidorDeTeste,
} from './server-helpers.js';

const h = (hhmm: string) => `2026-11-03T${hhmm}:00-03:00`;
const pedido = (sala: string, ini: string, fim: string, responsavel = 'Validador') => ({
  sala,
  inicio: h(ini),
  fim: h(fim),
  responsavel,
});
const GARAGEM_14 = pedido('sala-garagem', '14:00', '15:00');

const servidores: ServidorDeTeste[] = [];
afterEach(async () => {
  await Promise.all(servidores.splice(0).map((s) => s.fechar()));
});

async function subir(servico: ServicoSalas = criarServicoSalas(), opcoes: OpcoesServidorDeTeste = {}) {
  const s = await subirServidor(servico, opcoes);
  servidores.push(s);
  return s;
}

interface Pausa {
  readonly chave: string;
  readonly estado: string;
  readonly enum: string[];
}

function pausa(r: RespostaMcp): Pausa {
  const result = r.corpo.result ?? {};
  expect(result['resultType']).toBe('input_required');
  const pedidos = result['inputRequests'] as Record<string, { method: string; params: Record<string, unknown> }>;
  const chaves = Object.keys(pedidos);
  expect(chaves).toHaveLength(1);
  const chave = chaves[0] ?? '';
  const schema = pedidos[chave]?.params['requestedSchema'] as { properties: { sala: { enum: string[] } } };
  return { chave, estado: result['requestState'] as string, enum: schema.properties.sala.enum };
}

function retomar(
  url: string,
  args: Record<string, unknown>,
  chave: string,
  resposta: Record<string, unknown>,
  estado: string,
  opcoes: { capabilities?: Record<string, unknown> } = {},
) {
  return chamarMcp(
    url,
    'tools/call',
    { name: 'reservar_sala', arguments: args, inputResponses: { [chave]: resposta }, requestState: estado },
    { nome: 'reservar_sala', ...opcoes },
  );
}

const aceitar = (sala: string) => ({ action: 'accept', content: { sala } });

describe('conflito -> input_required', () => {
  it('forma do wire 03: uma chave, elicitation form, enum na ordem, requestState, sem isError', async () => {
    const { url } = await subir();
    const r = await chamarTool(url, 'reservar_sala', GARAGEM_14);
    expect(r.status).toBe(200);
    const result = r.corpo.result ?? {};
    expect(result['resultType']).toBe('input_required');
    expect(result['isError']).toBeUndefined();
    expect(result['content']).toBeUndefined();
    const { chave, estado, enum: alternativas } = pausa(r);
    expect(chave).toBe(CHAVE_ESCOLHA);
    expect(estado).toMatch(/^v1\./);
    expect(alternativas).toEqual(['sala-fusca', 'sala-mirante']);
    const entrada = (result['inputRequests'] as Record<string, unknown>)[chave];
    expect(entrada).toEqual({
      method: 'elicitation/create',
      params: {
        mode: 'form',
        message: MENSAGEM_ESCOLHA,
        requestedSchema: {
          type: 'object',
          properties: {
            sala: {
              type: 'string',
              title: 'Sala',
              description: 'Sala alternativa escolhida',
              enum: ['sala-fusca', 'sala-mirante'],
            },
          },
          required: ['sala'],
        },
      },
    });
  });

  it('alternativa unica: enum com um item', async () => {
    const servico = criarServicoSalas();
    servico.reservar(pedido('sala-fusca', '14:00', '15:00'));
    const { url } = await subir(servico);
    expect(pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14)).enum).toEqual(['sala-mirante']);
  });

  it('sem alternativas: isError com a mensagem exata, sem elicitation', async () => {
    const { url } = await subir();
    await chamarTool(url, 'reservar_sala', pedido('sala-mirante', '11:00', '12:00'));
    const r = await chamarTool(url, 'reservar_sala', pedido('sala-mirante', '11:00', '12:00'));
    expect(r.corpo.result?.isError).toBe(true);
    expect(texto(r)).toContain(MENSAGENS.semAlternativa);
    expect(r.corpo.result?.['inputRequests']).toBeUndefined();
  });

  it('cliente sem capability de elicitation: -32021 + requiredCapabilities, HTTP 400 (nativo do SDK)', async () => {
    const { url } = await subir();
    const r = await chamarMcp(
      url,
      'tools/call',
      { name: 'reservar_sala', arguments: GARAGEM_14 },
      { nome: 'reservar_sala', capabilities: {} },
    );
    expect(r.status).toBe(400);
    expect(r.corpo.error?.code).toBe(-32021);
    expect(r.corpo.error?.data).toMatchObject({ requiredCapabilities: { elicitation: { form: {} } } });
  });

  it('capability e avaliada por request: depois do -32021, o mesmo pedido com capability pausa', async () => {
    const { url } = await subir();
    await chamarMcp(url, 'tools/call', { name: 'reservar_sala', arguments: GARAGEM_14 }, { nome: 'reservar_sala', capabilities: {} });
    expect(pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14)).enum).toEqual(['sala-fusca', 'sala-mirante']);
  });
});

describe('retry', () => {
  it('a chave volta igual e accept reserva a sala escolhida com os dados selados e a politica', async () => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', pedido('sala-fusca', '16:00', '17:00')));
    expect(p.enum).toEqual(['sala-garagem', 'sala-mirante']);
    const r = await retomar(url, pedido('sala-fusca', '16:00', '17:00'), p.chave, aceitar('sala-garagem'), p.estado);
    const result = r.corpo.result ?? {};
    expect(result['resultType']).toBe('complete');
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      reserva: expect.stringMatching(/^res-\d{4}$/) as unknown,
      reservado: true,
      sala: 'sala-garagem',
      inicio: h('16:00'),
      fim: h('17:00'),
      responsavel: 'Validador',
      politica: '2026-11-01',
      motivo: null,
    });
    expect(JSON.parse(texto(r))).toEqual(result.structuredContent);
    expect(servico.consultarDisponibilidade(pedido('sala-garagem', '16:00', '17:00')).livre).toBe(false);
  });

  it('argumentos adulterados no retry nao tomam efeito: valem os selados (check 18)', async () => {
    const { url } = await subir();
    await chamarTool(url, 'reservar_sala', pedido('sala-garagem', '09:00', '10:00', 'Ocupante'));
    const p = pausa(await chamarTool(url, 'reservar_sala', pedido('sala-garagem', '09:00', '10:00', 'Doc')));
    const r = await retomar(url, pedido('sala-mirante', '13:00', '14:00', 'Biff'), p.chave, aceitar('sala-fusca'), p.estado);
    expect(r.corpo.result?.structuredContent).toMatchObject({
      reservado: true,
      sala: 'sala-fusca',
      inicio: '2026-11-03T09:00:00-03:00',
      fim: '2026-11-03T10:00:00-03:00',
      responsavel: 'Doc',
    });
  });

  it('escolha fora do enum selado pergunta de novo com as mesmas alternativas, sem reservar', async () => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    for (const sala of ['sala-aquario', 'sala-garagem']) {
      const de_novo = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar(sala), p.estado));
      expect(de_novo.chave).toBe(p.chave);
      expect(de_novo.enum).toEqual(['sala-fusca', 'sala-mirante']);
      expect(de_novo.estado).toMatch(/^v1\./);
    }
    expect(servico.consultarDisponibilidade(pedido('sala-aquario', '14:00', '15:00')).livre).toBe(true);
    // o estado reemitido tambem conclui
    const novo = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('sala-aquario'), p.estado));
    const r = await retomar(url, GARAGEM_14, novo.chave, aceitar('sala-mirante'), novo.estado);
    expect(r.corpo.result?.structuredContent).toMatchObject({ reservado: true, sala: 'sala-mirante' });
  });

  it('escolha invalida pergunta de novo com as alternativas ATUAIS (nao as seladas), sem reservar', async () => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    expect(p.enum).toEqual(['sala-fusca', 'sala-mirante']);
    servico.reservar(pedido('sala-fusca', '14:00', '15:00', 'Outro'));
    const de_novo = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('nope'), p.estado));
    expect(de_novo.enum).toEqual(['sala-mirante']);
    // e se nada mais estiver livre: isError do dominio, sem elicitation
    servico.reservar(pedido('sala-mirante', '14:00', '15:00', 'Outro'));
    const r = await retomar(url, GARAGEM_14, de_novo.chave, aceitar('nope'), de_novo.estado);
    expect(r.corpo.result?.isError).toBe(true);
    expect(texto(r)).toBe('Sem alternativas disponiveis no intervalo');
    expect(r.corpo.result?.['inputRequests']).toBeUndefined();
  });

  it('inputResponses ausente ou sem sala: pergunta de novo', async () => {
    const { url } = await subir();
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    const semResposta = await chamarMcp(
      url,
      'tools/call',
      { name: 'reservar_sala', arguments: GARAGEM_14, requestState: p.estado },
      { nome: 'reservar_sala' },
    );
    expect(pausa(semResposta).enum).toEqual(['sala-fusca', 'sala-mirante']);
    expect(pausa(await retomar(url, GARAGEM_14, p.chave, { action: 'accept', content: {} }, p.estado)).enum).toEqual([
      'sala-fusca',
      'sala-mirante',
    ]);
  });

  it.each([
    ['decline', 'recusado'],
    ['cancel', 'cancelado'],
  ])('%s conclui sem reservar, sem isError, reservado false e motivo', async (action, motivo) => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    const r = await retomar(url, GARAGEM_14, p.chave, { action }, p.estado);
    const result = r.corpo.result ?? {};
    expect(result['resultType']).toBe('complete');
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      reserva: null,
      reservado: false,
      sala: null,
      inicio: null,
      fim: null,
      responsavel: null,
      politica: null,
      motivo,
    });
    expect(JSON.parse(texto(r))).toEqual(result.structuredContent);
    expect(servico.consultarDisponibilidade(pedido('sala-fusca', '14:00', '15:00')).livre).toBe(true);
  });

  it('sala escolhida ocupada nesse meio tempo: novo input_required com as alternativas atuais', async () => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    servico.reservar(pedido('sala-fusca', '14:00', '15:00', 'Outro'));
    const de_novo = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('sala-fusca'), p.estado));
    expect(de_novo.enum).toEqual(['sala-mirante']);
    const r = await retomar(url, pedido('x', '08:00', '09:00'), de_novo.chave, aceitar('sala-mirante'), de_novo.estado);
    expect(r.corpo.result?.structuredContent).toMatchObject({ sala: 'sala-mirante', inicio: h('14:00'), responsavel: 'Validador' });
  });

  it('sala escolhida ocupada: alternativas novas relativas a sala pedida originalmente, nao a escolhida', async () => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    expect(p.enum).toEqual(['sala-fusca', 'sala-mirante']);
    servico.reservar(pedido('sala-mirante', '14:00', '15:00', 'Outro'));
    // base continua sendo garagem (12): fusca (12) e valida, mesmo menor que mirante (20)
    const de_novo = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('sala-mirante'), p.estado));
    expect(de_novo.chave).toBe(p.chave);
    expect(de_novo.enum).toEqual(['sala-fusca']);
    const r = await retomar(url, pedido('x', '08:00', '09:00', 'Biff'), de_novo.chave, aceitar('sala-fusca'), de_novo.estado);
    const result = r.corpo.result ?? {};
    expect(result['resultType']).toBe('complete');
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      reservado: true,
      sala: 'sala-fusca',
      inicio: h('14:00'),
      fim: h('15:00'),
      responsavel: 'Validador',
    });
    expect(servico.consultarDisponibilidade(pedido('sala-fusca', '14:00', '15:00')).livre).toBe(false);
  });

  it('estado reemitido sela o pedido original: um segundo conflito mantem a mesma base', async () => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    servico.reservar(pedido('sala-mirante', '14:00', '15:00', 'Outro'));
    const de_novo = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('sala-mirante'), p.estado));
    expect(de_novo.enum).toEqual(['sala-fusca']);
    servico.reservar(pedido('sala-fusca', '14:00', '15:00', 'Outro'));
    const r = await retomar(url, GARAGEM_14, de_novo.chave, aceitar('sala-fusca'), de_novo.estado);
    expect(r.corpo.result?.isError).toBe(true);
    expect(texto(r)).toContain(MENSAGENS.semAlternativa);
  });

  it('sala escolhida ocupada e nada mais livre com capacidade >= a pedida: isError do dominio', async () => {
    const servico = criarServicoSalas();
    const { url } = await subir(servico);
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    servico.reservar(pedido('sala-mirante', '14:00', '15:00', 'Outro'));
    servico.reservar(pedido('sala-fusca', '14:00', '15:00', 'Outro'));
    const r = await retomar(url, GARAGEM_14, p.chave, aceitar('sala-mirante'), p.estado);
    expect(r.corpo.result?.['resultType']).toBe('complete');
    expect(r.corpo.result?.isError).toBe(true);
    expect(r.corpo.result?.['inputRequests']).toBeUndefined();
    expect(texto(r)).toContain(MENSAGENS.semAlternativa);
  });

  it('o mesmo estado pode ser reapresentado (servidor nao guarda nem consome nada)', async () => {
    const { url } = await subir();
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    const a = await retomar(url, GARAGEM_14, p.chave, { action: 'decline' }, p.estado);
    const b = await retomar(url, GARAGEM_14, p.chave, { action: 'decline' }, p.estado);
    expect(a.corpo.result?.structuredContent).toEqual(b.corpo.result?.structuredContent);
  });
});

describe('integridade do requestState', () => {
  it('adulterado: -32602; o estado original continua valido depois (checks 17 e 19)', async () => {
    const { url, logs } = await subir();
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    const adulterado = p.estado.slice(0, -6) + (p.estado.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA');
    const r = await retomar(url, GARAGEM_14, p.chave, aceitar('sala-fusca'), adulterado);
    expect(r.corpo.error?.code).toBe(-32602);
    expect(r.corpo.result).toBeUndefined();
    expect(logs.join('\n')).toContain('mac');

    const recusa = await retomar(url, GARAGEM_14, p.chave, { action: 'decline' }, p.estado);
    expect(recusa.corpo.result?.structuredContent).toMatchObject({ reservado: false });
  });

  it('payload trocado (corpo de outro estado com o MAC deste): -32602', async () => {
    const { url } = await subir();
    const a = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    const b = pausa(await chamarTool(url, 'reservar_sala', pedido('sala-fusca', '16:00', '17:00')));
    const [, corpoB] = b.estado.split('.');
    const [prefixo, , macA] = a.estado.split('.');
    const r = await retomar(url, GARAGEM_14, a.chave, aceitar('sala-fusca'), `${prefixo}.${corpoB}.${macA}`);
    expect(r.corpo.error?.code).toBe(-32602);
  });

  it('lixo e formato invalido: -32602', async () => {
    const { url } = await subir();
    for (const estado of ['nao-e-estado', 'v1.', 'v1.abc.def', '']) {
      const r = await retomar(url, GARAGEM_14, CHAVE_ESCOLHA, aceitar('sala-fusca'), estado);
      expect(r.corpo.error?.code).toBe(-32602);
    }
  });

  it('expirado (relogio injetado): valido ate o TTL, -32602 depois', async () => {
    let agora = Date.UTC(2026, 10, 3, 17, 0, 0);
    const { url, logs } = await subir(criarServicoSalas(), { codec: { agora: () => agora } });
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));

    agora += (TTL_REQUEST_STATE_SEGUNDOS - 1) * 1000;
    const dentro = await retomar(url, GARAGEM_14, p.chave, { action: 'decline' }, p.estado);
    expect(dentro.corpo.result?.structuredContent).toMatchObject({ reservado: false });

    agora += 2000;
    const fora = await retomar(url, GARAGEM_14, p.chave, { action: 'decline' }, p.estado);
    expect(fora.corpo.error?.code).toBe(-32602);
    expect(logs.join('\n')).toContain('expired');
  });

  it('estados reemitidos na mesma pausa herdam o prazo do primeiro conflito (escolha invalida nao estende)', async () => {
    let agora = Date.UTC(2026, 10, 3, 17, 0, 0);
    const servico = criarServicoSalas();
    const { url } = await subir(servico, { codec: { agora: () => agora } });
    let p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    // escolhas invalidas a cada 5 min: cada uma devolve um estado novo...
    for (let i = 0; i < 2; i++) {
      agora += 5 * 60 * 1000;
      p = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('nope'), p.estado));
    }
    // ...e a sala escolhida ocupada tambem reemite, ainda com o mesmo prazo
    servico.reservar(pedido('sala-fusca', '14:00', '15:00', 'Outro'));
    agora += 4 * 60 * 1000;
    p = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('sala-fusca'), p.estado));
    expect(p.enum).toEqual(['sala-mirante']);
    // 14 min desde o primeiro conflito: o estado mais novo ainda vale
    const dentro = await retomar(url, GARAGEM_14, p.chave, aceitar('nope'), p.estado);
    p = pausa(dentro);
    // passou do TTL contado do PRIMEIRO conflito (nao do ultimo estado): -32602
    agora += (60 + 1) * 1000;
    const fora = await retomar(url, GARAGEM_14, p.chave, aceitar('sala-mirante'), p.estado);
    expect(fora.corpo.error?.code).toBe(-32602);
    expect(servico.consultarDisponibilidade(pedido('sala-mirante', '14:00', '15:00')).livre).toBe(true);
  });

  it.each([
    ['escolha invalida', (url: string, e: string) => retomar(url, GARAGEM_14, CHAVE_ESCOLHA, aceitar('nope'), e)],
    ['sala escolhida ocupada', (url: string, e: string) => retomar(url, GARAGEM_14, CHAVE_ESCOLHA, aceitar('sala-fusca'), e)],
  ])('estado antigo sem prazo: a reemissao (%s) fixa o prazo, e as seguintes nao estendem', async (_nome, reperguntar) => {
    let agora = Date.UTC(2026, 10, 3, 17, 0, 0);
    const chave = new Uint8Array(randomBytes(32));
    const servico = criarServicoSalas();
    const { url } = await subir(servico, { chave, codec: { agora: () => agora } });
    const codec = criarCodecRequestState(chave, { agora: () => agora });
    const ctx = { mcpReq: { method: 'tools/call' } } as unknown as Parameters<typeof codec.verify>[1];
    // estado selado antes do deploy do prazo absoluto: mesmo formato, sem `prazo`
    const antigo = await codec.mint(
      { v: 1, tool: 'reservar_sala', chave: CHAVE_ESCOLHA, pedido: GARAGEM_14, alternativas: ['sala-fusca', 'sala-mirante'] },
      ctx,
    );
    servico.reservar(pedido('sala-garagem', '14:00', '15:00', 'Outro'));
    servico.reservar(pedido('sala-fusca', '14:00', '15:00', 'Outro'));

    agora += 10 * 60 * 1000;
    const prazo = Math.floor(agora / 1000) + TTL_REQUEST_STATE_SEGUNDOS;
    const p = pausa(await reperguntar(url, antigo));
    expect(p.enum).toEqual(['sala-mirante']);
    expect(await codec.verify(p.estado, ctx)).toMatchObject({ prazo });

    // a reemissao seguinte herda esse prazo em vez de ganhar outro TTL
    agora += 10 * 60 * 1000;
    const q = pausa(await retomar(url, GARAGEM_14, p.chave, aceitar('nope'), p.estado));
    expect(await codec.verify(q.estado, ctx)).toMatchObject({ prazo });
    agora = (prazo + 1) * 1000;
    const fora = await retomar(url, GARAGEM_14, q.chave, aceitar('sala-mirante'), q.estado);
    expect(fora.corpo.error?.code).toBe(-32602);
  });

  it('estado de tools/call e amarrado ao metodo: reapresentado em resources/read da -32602', async () => {
    const { url, logs } = await subir();
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    const r = await chamarMcp(url, 'resources/read', { uri: 'politica://uso', requestState: p.estado }, { nome: 'politica://uso' });
    expect(r.corpo.error?.code).toBe(-32602);
    expect(logs.join('\n')).toContain('bind');
  });

  it('estado de reservar_sala apresentado em outra tool nao a desvia (estado so serve a reservar_sala)', async () => {
    const { url } = await subir();
    const p = pausa(await chamarTool(url, 'reservar_sala', GARAGEM_14));
    const r = await chamarMcp(
      url,
      'tools/call',
      { name: 'listar_salas', arguments: {}, requestState: p.estado },
      { nome: 'listar_salas' },
    );
    expect(r.corpo.result?.structuredContent).toHaveProperty('salas');
  });

  it('segredo diferente (outro deploy): -32602', async () => {
    const a = await subir();
    const b = await subir();
    const p = pausa(await chamarTool(a.url, 'reservar_sala', GARAGEM_14));
    const r = await retomar(b.url, GARAGEM_14, p.chave, aceitar('sala-fusca'), p.estado);
    expect(r.corpo.error?.code).toBe(-32602);
  });

  it('restart com o mesmo segredo: o retry conclui no processo novo', async () => {
    const chave = new Uint8Array(randomBytes(32));
    const antes = await subir(criarServicoSalas(), { chave });
    const p = pausa(await chamarTool(antes.url, 'reservar_sala', GARAGEM_14));
    await antes.fechar();
    servidores.splice(servidores.indexOf(antes), 1);

    const depois = await subir(criarServicoSalas(), { chave });
    const r = await retomar(depois.url, GARAGEM_14, p.chave, aceitar('sala-fusca'), p.estado);
    expect(r.corpo.result?.['resultType']).toBe('complete');
    expect(r.corpo.result?.structuredContent).toMatchObject({ reservado: true, sala: 'sala-fusca', responsavel: 'Validador' });
  });
});

describe('criarCodecRequestState', () => {
  it('mint com expiraEm: expira no menor entre o prazo e agora + TTL', async () => {
    let agora = Date.UTC(2026, 10, 3, 17, 0, 0);
    const codec = criarCodecRequestState(new Uint8Array(32), { agora: () => agora });
    const ctx = { mcpReq: { method: 'tools/call' } } as unknown as Parameters<typeof codec.verify>[1];
    const inicio = Math.floor(agora / 1000);
    expect(codec.novoPrazo()).toBe(inicio + TTL_REQUEST_STATE_SEGUNDOS);
    const curto = await codec.mint({ n: 1 }, ctx, inicio + 60);
    const longo = await codec.mint({ n: 2 }, ctx, inicio + 10 * TTL_REQUEST_STATE_SEGUNDOS);
    agora += 61 * 1000;
    await expect(codec.verify(curto, ctx)).rejects.toThrow('expired');
    await expect(codec.verify(longo, ctx)).resolves.toEqual({ n: 2 });
    agora += TTL_REQUEST_STATE_SEGUNDOS * 1000;
    await expect(codec.verify(longo, ctx)).rejects.toThrow();
  });

  it('limite do TTL: valido exatamente no segundo de expiracao, expirado um segundo depois', async () => {
    let agora = Date.UTC(2026, 10, 3, 17, 0, 0) + 999;
    const codec = criarCodecRequestState(new Uint8Array(32), { agora: () => agora });
    const ctx = { mcpReq: { method: 'tools/call' } } as unknown as Parameters<typeof codec.verify>[1];
    const expira = Math.floor(agora / 1000) + 60;
    const estado = await codec.mint({ n: 1 }, ctx, expira);
    agora = expira * 1000 + 999;
    await expect(codec.verify(estado, ctx)).resolves.toEqual({ n: 1 });
    agora = (expira + 1) * 1000;
    await expect(codec.verify(estado, ctx)).rejects.toThrow('expired');
  });

  it.each([0, 60, 299, 1801, 3600, 900.5])('recusa TTL fora de 5-30 min: %s', (ttl) => {
    expect(() => criarCodecRequestState(new Uint8Array(32), { ttlSegundos: ttl })).toThrow(RangeError);
  });

  it('aceita os limites e usa 900s por padrao', () => {
    expect(TTL_REQUEST_STATE_SEGUNDOS).toBe(900);
    expect(() => criarCodecRequestState(new Uint8Array(32), { ttlSegundos: 300 })).not.toThrow();
    expect(() => criarCodecRequestState(new Uint8Array(32), { ttlSegundos: 1800 })).not.toThrow();
  });
});
