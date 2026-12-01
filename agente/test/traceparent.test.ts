import { describe, expect, it } from 'vitest';
import {
  filhoDe,
  formatarLinhaLog,
  lerTraceparent,
  logAgente,
  novoTraceparent,
  paraHeader,
} from '../src/observability/traceparent.js';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN = '00f067aa0ba902b7';
const EXEMPLO = `00-${TRACE}-${SPAN}-01`; // exemplos/wire/08 e 10
const FORMATO = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

describe('lerTraceparent', () => {
  it('le o header dos exemplos de wire', () => {
    expect(lerTraceparent(EXEMPLO)).toEqual({ versao: '00', traceId: TRACE, parentId: SPAN, flags: '01' });
  });

  it('aceita o formato que o validador gera (00-<32hex>-<16hex>-01)', () => {
    const t = lerTraceparent(`00-${'a1'.repeat(16)}-${'b2'.repeat(8)}-01`);
    expect(t?.traceId).toBe('a1'.repeat(16));
  });

  it('tolera espacos e tabs em volta', () => {
    expect(lerTraceparent(`  \t${EXEMPLO} `)?.traceId).toBe(TRACE);
  });

  it('aceita versao futura com campos extras apos "-"', () => {
    expect(lerTraceparent(`cc-${TRACE}-${SPAN}-01-extra`)).toEqual({ versao: 'cc', traceId: TRACE, parentId: SPAN, flags: '01' });
  });

  it.each([
    ['ausente', undefined],
    ['vazio', ''],
    ['so espacos', '   '],
    ['trace-id todo zero', `00-${'0'.repeat(32)}-${SPAN}-01`],
    ['parent-id todo zero', `00-${TRACE}-${'0'.repeat(16)}-01`],
    ['versao ff', `ff-${TRACE}-${SPAN}-01`],
    ['trace-id maiusculo', `00-${TRACE.toUpperCase()}-${SPAN}-01`],
    ['parent-id maiusculo', `00-${TRACE}-00F067AA0BA902B7-01`],
    ['versao maiuscula', `0A-${TRACE}-${SPAN}-01`],
    ['flags maiusculas', `00-${TRACE}-${SPAN}-0A`],
    ['trace-id curto', `00-${TRACE.slice(1)}-${SPAN}-01`],
    ['trace-id longo', `00-${TRACE}0-${SPAN}-01`],
    ['parent-id curto', `00-${TRACE}-${SPAN.slice(1)}-01`],
    ['flags com 1 digito', `00-${TRACE}-${SPAN}-1`],
    ['nao hex', `00-${TRACE.slice(0, 31)}g-${SPAN}-01`],
    ['versao 00 com campo extra', `${EXEMPLO}-extra`],
    ['versao futura com sufixo sem "-"', `cc-${TRACE}-${SPAN}-01x`],
    ['separador errado', `00_${TRACE}_${SPAN}_01`],
    ['campos faltando', `00-${TRACE}-${SPAN}`],
    ['espaco interno', `00- ${TRACE}-${SPAN}-01`],
  ])('trata como ausente: %s', (_nome, header) => {
    expect(lerTraceparent(header)).toBeUndefined();
  });
});

describe('filhoDe', () => {
  it('mantem trace-id e flags e troca o span-id', () => {
    const pai = lerTraceparent(EXEMPLO);
    if (pai === undefined) throw new Error('fixture invalida');
    const filho = filhoDe(pai);
    expect(filho).toMatch(FORMATO);
    const lido = lerTraceparent(filho);
    expect(lido?.traceId).toBe(TRACE);
    expect(lido?.flags).toBe('01');
    expect(lido?.parentId).not.toBe(SPAN);
  });

  it('propriedade: muitos filhos, mesmo trace-id, span-ids distintos e validos', () => {
    const pai = lerTraceparent(EXEMPLO);
    if (pai === undefined) throw new Error('fixture invalida');
    const spans = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const lido = lerTraceparent(filhoDe(pai));
      expect(lido).toBeDefined();
      expect(lido?.traceId).toBe(TRACE);
      expect(lido?.parentId).not.toBe('0'.repeat(16));
      spans.add(lido?.parentId ?? '');
    }
    expect(spans.size).toBe(500);
  });

  it('de pai com versao futura emite versao 00 (unica que sabemos gerar)', () => {
    const pai = lerTraceparent(`cc-${TRACE}-${SPAN}-03-extra`);
    if (pai === undefined) throw new Error('fixture invalida');
    expect(filhoDe(pai)).toMatch(new RegExp(`^00-${TRACE}-[0-9a-f]{16}-03$`));
  });
});

describe('novoTraceparent', () => {
  it('gera header valido, sampled, com trace-ids distintos', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = novoTraceparent();
      expect(paraHeader(t)).toMatch(FORMATO);
      expect(lerTraceparent(paraHeader(t))).toEqual(t);
      expect(t.flags).toBe('01');
      ids.add(t.traceId);
    }
    expect(ids.size).toBe(200);
  });
});

describe('logAgente', () => {
  it('formata uma linha [agente] evento k=v, omitindo undefined', () => {
    expect(formatarLinhaLog('mcp.request', { metodo: 'tools/call', id: 3, traceparent: EXEMPLO, nada: undefined })).toBe(
      `[agente] mcp.request metodo=tools/call id=3 traceparent=${EXEMPLO}`,
    );
  });

  it('cita valores com espaco, aspas, = ou quebra de linha (sempre uma linha)', () => {
    const linha = formatarLinhaLog('a2a.erro', { motivo: 'linha 1\nlinha 2', vazio: '' });
    expect(linha).toBe('[agente] a2a.erro motivo="linha 1\\nlinha 2" vazio=""');
    expect(linha).not.toContain('\n');
  });

  it.each(['requestState', 'requeststate', 'REQUEST_STATE', 'request-state'])(
    'nunca imprime o valor de um campo %s',
    (chave) => {
      const linha = formatarLinhaLog('mcp.input_required', { [chave]: 'eyJzZWdyZWRvIjoxfQ.assinatura' });
      expect(linha).not.toContain('eyJzZWdyZWRvIjoxfQ');
      expect(linha).toContain('[omitido]');
    },
  );

  it('escreve exatamente uma linha no destino', () => {
    const saidas: string[] = [];
    logAgente('task.criada', { task: 'task-1' }, (s) => saidas.push(s));
    expect(saidas).toEqual(['[agente] task.criada task=task-1\n']);
  });
});
