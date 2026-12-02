/**
 * Suite e2e caixa-preta do servidor MCP (fase 03): processo real, HTTP real,
 * wire de exemplos/wire/01-06 e 11. Cada teste sobe um processo novo.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- corpo JSON-RPC cru, inspecionado dinamicamente */
import { afterEach, describe, expect, it } from 'vitest';
import { adulterar, h, novoSegredo, novoTraceparent, ServidorMcp, type RespostaMcp } from './harness.js';

const SEM_ALTERNATIVA = 'Sem alternativas disponiveis no intervalo';
interface Pedido {
  sala: string;
  inicio: string;
  fim: string;
  responsavel: string;
}
const CONFLITO: Pedido = { sala: 'sala-garagem', inicio: h('14:00'), fim: h('15:00'), responsavel: 'Marty' };

const ALFABETO_B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Espera ate `condicao` valer, com teto: nunca pendura; quem chama confere depois. */
async function esperarAte(condicao: () => boolean, tetoMs = 3000): Promise<void> {
  const limite = Date.now() + tetoMs;
  while (!condicao()) {
    if (Date.now() > limite) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

const vivos: ServidorMcp[] = [];
async function subir(segredo?: string): Promise<ServidorMcp> {
  const s = await ServidorMcp.iniciar(segredo);
  vivos.push(s);
  return s;
}

afterEach(async () => {
  await Promise.all(vivos.splice(0).map((s) => s.parar()));
});

function texto(resultado: any): string {
  return ((resultado?.content ?? []) as { text?: string }[]).map((p) => p.text ?? '').join(' ');
}

/** Dispara o conflito padrao e devolve chave + requestState, conferindo o basico. */
async function pausar(s: ServidorMcp, args = CONFLITO): Promise<{ chave: string; estado: string; r: RespostaMcp }> {
  const r = await s.reservar(args.sala, args.inicio, args.fim, args.responsavel);
  const res = r.body.result ?? {};
  expect(r.body.error, JSON.stringify(r.body)).toBeUndefined();
  expect(res.resultType, JSON.stringify(r.body)).toBe('input_required');
  const chaves = Object.keys(res.inputRequests ?? {});
  expect(chaves).toHaveLength(1);
  expect(typeof res.requestState).toBe('string');
  return { chave: chaves[0]!, estado: res.requestState as string, r };
}

async function livre(s: ServidorMcp, sala: string, inicio: string, fim: string): Promise<boolean> {
  const r = await s.consultar(sala, inicio, fim);
  const sc = r.body.result?.structuredContent;
  expect(sc, JSON.stringify(r.body)).toBeDefined();
  return sc.livre as boolean;
}

describe('servidor-mcp e2e (processo real)', () => {
  it('1. listar_salas devolve as 5 salas e structuredContent == JSON do bloco de texto', async () => {
    const s = await subir();
    const r = await s.chamar('listar_salas', {});
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(r.id);
    const res = r.body.result;
    expect(res.resultType).toBe('complete');
    const ids = (res.structuredContent.salas as { id: string }[]).map((x) => x.id).sort();
    expect(ids).toEqual(['sala-aquario', 'sala-fusca', 'sala-garagem', 'sala-mirante', 'sala-porao']);
    expect(JSON.parse(texto(res))).toEqual(res.structuredContent);
  });

  it('2. conflito em sala-garagem 14-15 devolve input_required com form elicitation e requestState', async () => {
    const s = await subir();
    const { chave, estado, r } = await pausar(s);
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(r.id);
    expect(estado.length).toBeGreaterThan(0);
    const pedido = r.body.result.inputRequests[chave];
    expect(pedido.method).toBe('elicitation/create');
    expect(pedido.params.mode).toBe('form');
    const schema = pedido.params.requestedSchema;
    expect(schema.type).toBe('object');
    // schema plano: toda propriedade e primitiva
    for (const p of Object.values(schema.properties as Record<string, any>)) {
      expect(['string', 'number', 'integer', 'boolean']).toContain(p.type);
    }
    const sala = schema.properties.sala;
    const opcoes = sala.enum ?? (sala.const !== undefined ? [sala.const] : []);
    expect(opcoes).toEqual(['sala-fusca', 'sala-mirante']);
  });

  it('3. retry com id novo e accept sala-mirante conclui e ocupa a sala-mirante', async () => {
    const s = await subir();
    const { chave, estado, r: r1 } = await pausar(s);
    const r = await s.retomar(CONFLITO, chave, { action: 'accept', content: { sala: 'sala-mirante' } }, estado);
    expect(r.id).not.toBe(r1.id);
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(r.id);
    const res = r.body.result;
    expect(res?.resultType, JSON.stringify(r.body)).toBe('complete');
    expect(res.isError ?? false).toBe(false);
    expect(res.structuredContent).toMatchObject({
      reservado: true,
      sala: 'sala-mirante',
      inicio: CONFLITO.inicio,
      fim: CONFLITO.fim,
      responsavel: 'Marty',
      politica: '2026-11-01',
    });
    expect(JSON.parse(texto(res))).toEqual(res.structuredContent);
    expect(await livre(s, 'sala-mirante', CONFLITO.inicio, CONFLITO.fim)).toBe(false);
  });

  it('4. requestState adulterado devolve -32602, e o original continua valido', async () => {
    const s = await subir();
    const { chave, estado } = await pausar(s);
    const r = await s.retomar(CONFLITO, chave, { action: 'accept', content: { sala: 'sala-fusca' } }, adulterar(estado));
    expect(r.body.error?.code, JSON.stringify(r.body)).toBe(-32602);
    expect(r.body.result).toBeUndefined();
    expect(await livre(s, 'sala-fusca', CONFLITO.inicio, CONFLITO.fim)).toBe(true);

    const ok = await s.retomar(CONFLITO, chave, { action: 'accept', content: { sala: 'sala-fusca' } }, estado);
    expect(ok.body.result?.resultType, JSON.stringify(ok.body)).toBe('complete');
    expect(ok.body.result.structuredContent).toMatchObject({ reservado: true, sala: 'sala-fusca' });
  });

  it('4b. trocar so o ultimo caractere do requestState (qualquer um dos 63) devolve -32602', async () => {
    const s = await subir();
    const { chave, estado } = await pausar(s);
    const ultimo = estado.at(-1)!;
    const idx = ALFABETO_B64URL.indexOf(ultimo);
    expect(idx, estado).toBeGreaterThanOrEqual(0);
    // MAC de 32 bytes = 43 caracteres: os 2 bits baixos do ultimo sobram; o mesmo grupo de 4
    // decodifica para os mesmos bytes, e era ai que a maleabilidade passava.
    const mesmoGrupo = ALFABETO_B64URL.slice(idx & ~3, (idx & ~3) + 4).replace(ultimo, '');
    expect(mesmoGrupo).toHaveLength(3);
    const aceitos: string[] = [];
    for (const c of ALFABETO_B64URL.replace(ultimo, '')) {
      const r = await s.retomar(CONFLITO, chave, { action: 'accept', content: { sala: 'sala-fusca' } }, estado.slice(0, -1) + c);
      if (r.body.error?.code !== -32602 || r.body.result !== undefined) aceitos.push(`${c}${mesmoGrupo.includes(c) ? ' (mesmo grupo)' : ''}: ${JSON.stringify(r.body)}`);
    }
    expect(aceitos).toEqual([]);
    expect(await livre(s, 'sala-fusca', CONFLITO.inicio, CONFLITO.fim)).toBe(true);

    const ok = await s.retomar(CONFLITO, chave, { action: 'accept', content: { sala: 'sala-fusca' } }, estado);
    expect(ok.body.result?.resultType, JSON.stringify(ok.body)).toBe('complete');
    expect(ok.body.result.structuredContent).toMatchObject({ reservado: true, sala: 'sala-fusca' });
  });

  it('5. argumentos adulterados no retry nao tomam efeito (erro ou valores selados)', async () => {
    const s = await subir();
    const ocup = await s.reservar('sala-garagem', h('09:00'), h('10:00'), 'Ocupante');
    expect(ocup.body.result?.structuredContent?.reservado, JSON.stringify(ocup.body)).toBe(true);
    const original = { sala: 'sala-garagem', inicio: h('09:00'), fim: h('10:00'), responsavel: 'Doc' };
    const { chave, estado } = await pausar(s, original);

    const adulterados = { sala: 'sala-mirante', inicio: h('13:00'), fim: h('14:00'), responsavel: 'Biff' };
    const r = await s.retomar(adulterados, chave, { action: 'accept', content: { sala: 'sala-fusca' } }, estado);
    if (r.body.error) {
      expect(typeof r.body.error.code).toBe('number');
    } else {
      const res = r.body.result;
      expect(res?.resultType, JSON.stringify(r.body)).toBe('complete');
      expect(res.structuredContent).toMatchObject({
        reservado: true,
        sala: 'sala-fusca',
        inicio: original.inicio,
        fim: original.fim,
        responsavel: 'Doc',
      });
    }
    // os valores adulterados nunca viram reserva
    expect(await livre(s, 'sala-mirante', adulterados.inicio, adulterados.fim)).toBe(true);
    expect(await livre(s, 'sala-fusca', adulterados.inicio, adulterados.fim)).toBe(true);
  });

  for (const action of ['decline', 'cancel'] as const) {
    it(`6. ${action} conclui sem reservar, sem isError, com reservado false e motivo`, async () => {
      const s = await subir();
      const { chave, estado } = await pausar(s);
      const r = await s.retomar(CONFLITO, chave, { action }, estado);
      expect(r.status).toBe(200);
      const res = r.body.result;
      expect(res?.resultType, JSON.stringify(r.body)).toBe('complete');
      expect(res.isError ?? false).toBe(false);
      expect(res.structuredContent.reservado).toBe(false);
      expect(typeof res.structuredContent.motivo).toBe('string');
      expect(res.structuredContent.motivo.length).toBeGreaterThan(0);
      expect(await livre(s, 'sala-fusca', CONFLITO.inicio, CONFLITO.fim)).toBe(true);
      expect(await livre(s, 'sala-mirante', CONFLITO.inicio, CONFLITO.fim)).toBe(true);
    });
  }

  it('7. conflito sem capability form devolve -32021, data.requiredCapabilities e HTTP 400', async () => {
    const s = await subir();
    // a capability e avaliada request a request: um pedido anterior com form nao vaza
    await pausar(s);
    const r = await s.reservar(CONFLITO.sala, CONFLITO.inicio, CONFLITO.fim, 'Marty', { capabilities: {} });
    expect(r.status).toBe(400);
    expect(r.body.error?.code, JSON.stringify(r.body)).toBe(-32021);
    expect(r.body.error.data).toHaveProperty('requiredCapabilities');
  });

  it('8. _meta incompleto devolve -32602/400; Mcp-Name divergente devolve -32020', async () => {
    const s = await subir();
    for (const omitir of ['protocolVersion', 'clientCapabilities'] as const) {
      const r = await s.chamar('listar_salas', {}, { omitir });
      expect(r.status, omitir).toBe(400);
      expect(r.body.error?.code, `${omitir}: ${JSON.stringify(r.body)}`).toBe(-32602);
    }
    const r = await s.chamar('listar_salas', {}, { headers: { 'Mcp-Name': 'consultar_disponibilidade' } });
    expect(r.body.error?.code, JSON.stringify(r.body)).toBe(-32020);
  });

  it('9a. retry apos restart com o MESMO segredo conclui a reserva (CT-024)', async () => {
    const s = await subir();
    const { chave, estado } = await pausar(s);
    await s.reiniciar();
    const r = await s.retomar(CONFLITO, chave, { action: 'accept', content: { sala: 'sala-mirante' } }, estado);
    expect(r.body.result?.resultType, JSON.stringify(r.body)).toBe('complete');
    expect(r.body.result.structuredContent).toMatchObject({ reservado: true, sala: 'sala-mirante', responsavel: 'Marty' });
    expect(await livre(s, 'sala-mirante', CONFLITO.inicio, CONFLITO.fim)).toBe(false);
  });

  it('9b. retry apos restart com OUTRO segredo devolve -32602', async () => {
    const s = await subir();
    const { chave, estado } = await pausar(s);
    await s.reiniciar(novoSegredo());
    const r = await s.retomar(CONFLITO, chave, { action: 'accept', content: { sala: 'sala-mirante' } }, estado);
    expect(r.body.error?.code, JSON.stringify(r.body)).toBe(-32602);
    expect(await livre(s, 'sala-mirante', CONFLITO.inicio, CONFLITO.fim)).toBe(true);
  });

  it('10. conflito sem alternativa devolve isError com a mensagem exata e sem elicitation', async () => {
    const s = await subir();
    const primeira = await s.reservar('sala-mirante', h('11:00'), h('12:00'));
    expect(primeira.body.result?.structuredContent?.reservado, JSON.stringify(primeira.body)).toBe(true);
    const r = await s.reservar('sala-mirante', h('11:00'), h('12:00'));
    const res = r.body.result;
    expect(res?.isError, JSON.stringify(r.body)).toBe(true);
    expect(res.resultType ?? 'complete').toBe('complete');
    expect(res.inputRequests).toBeUndefined();
    expect(texto(res)).toContain(SEM_ALTERNATIVA);
  });

  it('11. stderr tem uma linha por request com metodo, id e traceparent, e nunca o segredo', async () => {
    const s = await subir();
    const { traceparent, traceId } = novoTraceparent();
    const enviados: RespostaMcp[] = [];
    enviados.push(await s.mcp('tools/list', {}, { traceparent }));
    enviados.push(await s.chamar('listar_salas', {}, { traceparent }));
    enviados.push(await s.reservar(CONFLITO.sala, CONFLITO.inicio, CONFLITO.fim, 'Marty', { traceparent }));
    enviados.push(await s.mcp('resources/read', { uri: 'politica://uso' }, { traceparent }));
    const metodos = ['tools/list', 'tools/call', 'tools/call', 'resources/read'];
    // o stderr do filho chega assincrono: espera a linha de cada id (com teto)
    await esperarAte(() => enviados.every((r) => s.stderr.includes(String(r.id))));
    const linhas = s.stderr.split('\n');
    enviados.forEach((r, i) => {
      const id = String(r.id);
      const doRequest = linhas.filter((l) => l.includes(id) && l.includes(metodos[i]!));
      expect(doRequest, `linhas do id ${id}:\n${s.stderr}`).toHaveLength(1);
      expect(doRequest[0]).toContain(traceId);
    });
    expect(s.stderr).not.toContain(s.segredo);
    expect(s.stdout).not.toContain(s.segredo);
  });

  it('12. tool inexistente e recusada; politica://uso e text/markdown com a versao; URI inexistente -32602', async () => {
    const s = await subir();
    const tool = await s.chamar('voar_delorean', {});
    const recusou = tool.body.error?.code === -32602 || tool.body.result?.isError === true;
    expect(recusou, JSON.stringify(tool.body)).toBe(true);

    const pol = await s.mcp('resources/read', { uri: 'politica://uso' });
    const conteudo = pol.body.result?.contents?.[0];
    expect(conteudo?.mimeType, JSON.stringify(pol.body)).toBe('text/markdown');
    expect(conteudo.uri).toBe('politica://uso');
    expect(conteudo.text).toContain('versao: 2026-11-01');

    const inexistente = await s.mcp('resources/read', { uri: 'politica://inexistente' });
    expect(inexistente.body.error?.code, JSON.stringify(inexistente.body)).toBe(-32602);
  });
});
