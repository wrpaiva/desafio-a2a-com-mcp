import { afterEach, describe, expect, it } from 'vitest';
import { formatarLinhaRequest } from '../src/protocol/log.js';
import { chamarMcp, chamarTool, POLITICA, servicoFalso, subirServidor, type ServidorDeTeste } from './server-helpers.js';

let servidor: ServidorDeTeste | undefined;
afterEach(async () => {
  await servidor?.fechar();
  servidor = undefined;
});

async function subir(): Promise<ServidorDeTeste> {
  servidor = await subirServidor(servicoFalso());
  return servidor;
}

const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

describe('resources', () => {
  it('politica://uso devolve o texto integral em text/markdown', async () => {
    const { url } = await subir();
    const r = await chamarMcp(url, 'resources/read', { uri: 'politica://uso' }, { nome: 'politica://uso' });
    const contents = r.corpo.result?.['contents'] as { uri: string; mimeType: string; text: string }[];
    expect(contents).toEqual([{ uri: 'politica://uso', mimeType: 'text/markdown', text: POLITICA.texto }]);
  });

  it('URI desconhecida devolve -32602 (nunca contents vazio)', async () => {
    const { url } = await subir();
    const r = await chamarMcp(url, 'resources/read', { uri: 'politica://inexistente' }, { nome: 'politica://inexistente' });
    expect(r.corpo.error?.code).toBe(-32602);
    expect(r.corpo.result).toBeUndefined();
  });
});

describe('protocolo (nativo do SDK)', () => {
  it('tool desconhecida e recusada com -32602', async () => {
    const { url } = await subir();
    const r = await chamarTool(url, 'voar_delorean', {});
    expect(r.corpo.error?.code).toBe(-32602);
  });

  it('_meta sem protocolVersion devolve -32602 com HTTP 400', async () => {
    const { url } = await subir();
    const r = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/list',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: { 'io.modelcontextprotocol/clientCapabilities': {} } },
      }),
    });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: { code: number } }).error.code).toBe(-32602);
  });

  it('responde JSON (nunca SSE) e declara tools + resources', async () => {
    const { url } = await subir();
    const r = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'server/discover',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    });
    expect(r.headers.get('content-type')).toMatch(/application\/json/);
    const corpo = (await r.json()) as { result: { capabilities: Record<string, unknown> } };
    expect(corpo.result.capabilities).toHaveProperty('tools');
    expect(corpo.result.capabilities).toHaveProperty('resources');
  });

  it('outros caminhos devolvem 404', async () => {
    const { url } = await subir();
    const r = await fetch(`${url}/outro`, { method: 'POST', body: '{}' });
    expect(r.status).toBe(404);
  });

  it('corpo que nao e JSON devolve -32700 e e logado', async () => {
    const s = await subir();
    const r = await fetch(`${s.url}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: { code: number } }).error.code).toBe(-32700);
    expect(s.logs.some((l) => l.includes('JSON invalido'))).toBe(true);
  });
});

describe('log de requests no stderr', () => {
  it('uma linha por request com method, id, Mcp-Name e traceparent', async () => {
    const s = await subir();
    await chamarMcp(s.url, 'tools/list', {}, { id: 'abc123' });
    await chamarTool(s.url, 'listar_salas', {}, TRACEPARENT);
    const linhas = s.logs.filter((l) => l.startsWith('[mcp] '));
    expect(linhas[0]).toBe('[mcp] method=tools/list id="abc123" traceparent=-');
    expect(linhas[1]).toMatch(
      new RegExp(`^\\[mcp\\] method=tools/call id="t-\\d+" name=listar_salas traceparent=${TRACEPARENT}$`),
    );
    expect(linhas).toHaveLength(2);
  });

  it('loga tambem requests que o SDK rejeita', async () => {
    const s = await subir();
    await chamarTool(s.url, 'voar_delorean', {});
    expect(s.logs.some((l) => l.includes('method=tools/call') && l.includes('name=voar_delorean'))).toBe(true);
  });

  it('formatarLinhaRequest: id numerico, sem traceparent e sem quebra de linha injetada', () => {
    expect(formatarLinhaRequest({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} })).toBe(
      '[mcp] method=tools/list id=7 traceparent=-',
    );
    expect(formatarLinhaRequest({ id: 1, method: 'x', params: { _meta: { traceparent: 'a\nb' } } })).toBe(
      '[mcp] method=x id=1 traceparent=a?b',
    );
    expect(formatarLinhaRequest(null)).toBe('[mcp] method=- id=- traceparent=-');
  });

  it('formatarLinhaRequest: valores comuns saem sem aspas, como antes', () => {
    const tp = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    expect(formatarLinhaRequest({ id: 'd97a87d4d09d', method: 'tools/call', params: { _meta: { traceparent: tp } } }, 'reservar_sala')).toBe(
      `[mcp] method=tools/call id="d97a87d4d09d" name=reservar_sala traceparent=${tp}`,
    );
    expect(formatarLinhaRequest({ id: 1, method: 'resources/read' }, 'politica://uso')).toBe(
      '[mcp] method=resources/read id=1 name=politica://uso traceparent=-',
    );
  });

  it('formatarLinhaRequest: espaco ou = no valor do cliente nao forja campo', () => {
    const falso = 'traceparent=00-feedfeedfeedfeedfeedfeedfeedfeed-00f067aa0ba902b7-01';
    const linha = formatarLinhaRequest({ id: `x ${falso}`, method: `tools/list ${falso}`, params: { _meta: { traceparent: `a ${falso}` } } }, `n ${falso}`);
    expect(linha).toBe(
      '[mcp] method="tools/list\\u0020traceparent\\u003d00-feedfeedfeedfeedfeedfeedfeedfeed-00f067aa0ba902b7-01"' +
        ' id="x\\u0020traceparent\\u003d00-feedfeedfeedfeedfeedfeedfeedfeed-00f067aa0ba902b7-01"' +
        ' name="n\\u0020traceparent\\u003d00-feedfeedfeedfeedfeedfeedfeedfeed-00f067aa0ba902b7-01"' +
        ' traceparent="a\\u0020traceparent\\u003d00-feedfeedfeedfeedfeedfeedfeedfeed-00f067aa0ba902b7-01"',
    );
    // Exatamente um campo por chave, e nenhum grep por trace forjado casa.
    expect(linha.match(/ traceparent=/g)).toHaveLength(1);
    expect(linha).not.toContain('traceparent=00-feed');
    expect(linha.split(' ')).toHaveLength(5);
    // O valor entre aspas e JSON valido e decodifica para o texto original.
    expect(JSON.parse(/^\[mcp\] method=(\S+)/.exec(linha)?.[1] ?? '')).toBe(`tools/list ${falso}`);
  });

  it('formatarLinhaRequest: vazio, aspas e barra invertida saem entre aspas; controle vira ?', () => {
    expect(formatarLinhaRequest({ id: 1, method: '' })).toBe('[mcp] method="" id=1 traceparent=-');
    expect(formatarLinhaRequest({ id: 1, method: 'a"b\\c' })).toBe('[mcp] method="a\\"b\\\\c" id=1 traceparent=-');
    expect(formatarLinhaRequest({ id: 1, method: 'a\tb' })).toBe('[mcp] method=a?b id=1 traceparent=-');
  });

  it('nunca loga argumentos nem requestState', () => {
    const linha = formatarLinhaRequest({
      id: 1,
      method: 'tools/call',
      params: { name: 'reservar_sala', arguments: { responsavel: 'Segredo' }, requestState: 'v1.ESTADO' },
    });
    expect(linha).not.toContain('Segredo');
    expect(linha).not.toContain('ESTADO');
  });
});
