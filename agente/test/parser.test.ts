import { describe, expect, it } from 'vitest';
import { interpretarMensagem, textoDasPartes, type Comando } from '../src/parser/pedido.js';

const DIA = '2026-11-03';
const h = (hora: string): string => `${DIA}T${hora}:00-03:00`;
const reservar = (sala: string, inicio: string, fim: string, responsavel: string): Comando => ({
  tipo: 'reservar',
  sala,
  inicio,
  fim,
  responsavel,
});

describe('interpretarMensagem: strings exatas do validador e dos exemplos de wire', () => {
  it.each<[string, Comando]>([
    // validador 24
    [`reservar sala=sala-porao inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc`, reservar('sala-porao', h('09:00'), h('10:00'), 'Doc')],
    // validador 27 e exemplos/wire/08
    [
      'reservar sala=sala-garagem inicio=2026-11-03T14:00:00-03:00 fim=2026-11-03T15:00:00-03:00 responsavel=Marty',
      reservar('sala-garagem', '2026-11-03T14:00:00-03:00', '2026-11-03T15:00:00-03:00', 'Marty'),
    ],
    // validador 32 (a)
    [`reservar sala=sala-garagem inicio=${h('14:30')} fim=${h('15:30')} responsavel=Biff`, reservar('sala-garagem', h('14:30'), h('15:30'), 'Biff')],
    // validador 33
    [`reservar sala=sala-fusca inicio=${h('16:00')} fim=${h('17:00')} responsavel=Lorraine`, reservar('sala-fusca', h('16:00'), h('17:00'), 'Lorraine')],
    [`reservar sala=sala-garagem inicio=${h('14:00')} fim=${h('15:00')} responsavel=George`, reservar('sala-garagem', h('14:00'), h('15:00'), 'George')],
    // validador 35: sala inexistente ainda e um pedido bem formado (a regra e do servidor MCP)
    [`reservar sala=sala-delorean inicio=${h('09:00')} fim=${h('10:00')} responsavel=Doc`, reservar('sala-delorean', h('09:00'), h('10:00'), 'Doc')],
    // validador 29 (fora do enum: decidido depois, contra as alternativas guardadas), 30, 31, 33; wire/10
    ['escolha=sala-aquario', { tipo: 'escolha', sala: 'sala-aquario' }],
    ['escolha=sala-fusca', { tipo: 'escolha', sala: 'sala-fusca' }],
    ['escolha=sala-mirante', { tipo: 'escolha', sala: 'sala-mirante' }],
    // validador 32 (b)
    ['escolha=recusar', { tipo: 'recusar' }],
  ])('%s', (texto, esperado) => {
    expect(interpretarMensagem(texto)).toEqual(esperado);
  });
});

describe('interpretarMensagem: tolerancias documentadas', () => {
  it.each<[string, string, Comando]>([
    ['espacos nas pontas', '  escolha=sala-fusca \n', { tipo: 'escolha', sala: 'sala-fusca' }],
    ['varios espacos/tabs entre tokens', 'reservar  sala=s1\tinicio=a   fim=b responsavel=Doc', reservar('s1', 'a', 'b', 'Doc')],
    ['responsavel com espacos (resto da linha)', 'reservar sala=s1 inicio=a fim=b responsavel=Emmett  Brown ', reservar('s1', 'a', 'b', 'Emmett  Brown')],
    ['responsavel com =', 'reservar sala=s1 inicio=a fim=b responsavel=a=b', reservar('s1', 'a', 'b', 'a=b')],
    ['responsavel nome composto', 'reservar sala=s1 inicio=a fim=b responsavel=Marty McFly', reservar('s1', 'a', 'b', 'Marty McFly')],
    ['responsavel com palavra parecida com chave', 'reservar sala=s1 inicio=a fim=b responsavel=Doc xsala=1 Sala=2 fim', reservar('s1', 'a', 'b', 'Doc xsala=1 Sala=2 fim')],
    ['valores nao sao validados (nada de regra de dominio)', 'reservar sala=XYZ inicio=ontem fim=amanha responsavel=?', reservar('XYZ', 'ontem', 'amanha', '?')],
    ['inicio sem normalizacao (string preservada)', 'reservar sala=s inicio=2026-11-03T09:00:00.000Z fim=x responsavel=y', reservar('s', '2026-11-03T09:00:00.000Z', 'x', 'y')],
    ['escolha com id qualquer', 'escolha=RECUSAR', { tipo: 'escolha', sala: 'RECUSAR' }],
  ])('%s', (_nome, texto, esperado) => {
    expect(interpretarMensagem(texto)).toEqual(esperado);
  });
});

describe('interpretarMensagem: entradas malformadas viram invalido', () => {
  it.each([
    ['vazio', ''],
    ['so espacos', '   '],
    ['linguagem natural', 'quero reservar a sala-porao amanha'],
    ['comando maiusculo', 'RESERVAR sala=s inicio=a fim=b responsavel=c'],
    ['chave maiuscula', 'reservar SALA=s inicio=a fim=b responsavel=c'],
    ['ordem diferente', 'reservar inicio=a sala=s fim=b responsavel=c'],
    ['responsavel antes do fim', 'reservar sala=s inicio=a responsavel=c fim=b'],
    ['chave faltando', 'reservar sala=s inicio=a responsavel=c'],
    ['chave duplicada', 'reservar sala=s sala=t inicio=a fim=b responsavel=c'],
    ['chave extra', 'reservar sala=s inicio=a fim=b extra=1 responsavel=c'],
    ['valor vazio', 'reservar sala= inicio=a fim=b responsavel=c'],
    ['responsavel vazio', 'reservar sala=s inicio=a fim=b responsavel='],
    ['responsavel so espacos', 'reservar sala=s inicio=a fim=b responsavel=   '],
    ['espaco em volta do =', 'reservar sala = s inicio=a fim=b responsavel=c'],
    ['sem argumentos', 'reservar'],
    ['prefixo colado', 'reservarsala=s inicio=a fim=b responsavel=c'],
    ['multilinha', 'reservar sala=s inicio=a fim=b responsavel=c\nescolha=x'],
    ['escolha vazia', 'escolha='],
    ['escolha com espaco', 'escolha=sala fusca'],
    ['escolha maiuscula', 'ESCOLHA=sala-fusca'],
    ['escolha com espaco antes do =', 'escolha =sala-fusca'],
    ['escolha dupla', 'escolha=a escolha=b'],
    ['escolha com =', 'escolha=a=b'],
  ])('%s', (_nome, texto) => {
    const c = interpretarMensagem(texto);
    expect(c.tipo).toBe('invalido');
    if (c.tipo === 'invalido') expect(c.motivo.length).toBeGreaterThan(0);
  });

  it.each([
    ['sala', 'reservar sala=a inicio=b fim=c responsavel=Marty sala=z fim=d'],
    ['inicio', 'reservar sala=a inicio=b fim=c responsavel=Marty McFly inicio=z'],
    ['fim', 'reservar sala=a inicio=b fim=c responsavel=Marty\tfim=d'],
    ['responsavel', 'reservar sala=a inicio=b fim=c responsavel=Marty responsavel=Biff'],
    ['sala', 'reservar sala=a inicio=b fim=c responsavel= sala=z'],
    ['sala', 'reservar sala=a inicio=b fim=c responsavel=Marty\u00A0sala=z'],
    ['inicio', 'reservar sala=a inicio=b fim=c responsavel=Marty\u2003inicio=z'],
    ['fim', 'reservar sala=a inicio=b fim=c responsavel=Marty\u3000fim=z'],
    ['responsavel', 'reservar sala=a inicio=b fim=c responsavel=\u00A0responsavel=Biff'],
  ])('chave %s repetida depois de responsavel e invalida (nao vira parte do nome)', (chave, texto) => {
    expect(interpretarMensagem(texto)).toEqual({
      tipo: 'invalido',
      motivo: `chave ${chave} repetida depois de responsavel; esperado: reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>`,
    });
  });

  it('chave sem espaco antes, dentro do nome, continua parte do nome', () => {
    expect(interpretarMensagem('reservar sala=a inicio=b fim=c responsavel=Ana-sala=z')).toMatchObject({
      tipo: 'reservar',
      responsavel: 'Ana-sala=z',
    });
  });

  it('e deterministico (mesma entrada, mesmo resultado)', () => {
    const texto = 'reservar sala=s inicio=a fim=b';
    expect(interpretarMensagem(texto)).toEqual(interpretarMensagem(texto));
  });
});

describe('textoDasPartes', () => {
  it('extrai o texto da forma A2A v1.0 dos exemplos de wire', () => {
    expect(textoDasPartes([{ text: 'escolha=sala-mirante' }])).toBe('escolha=sala-mirante');
  });

  it('junta varias partes de texto com quebra de linha, ignorando o resto', () => {
    expect(
      textoDasPartes([{ text: 'a' }, { data: { x: 1 } }, null, 'solto', { text: 3 }, { url: 'http://x' }, { text: 'b' }]),
    ).toBe('a\nb');
  });

  it.each([undefined, null, 'texto', 42, {}, { text: 'x' }, []])('tolera entrada sem partes de texto: %j', (partes) => {
    expect(textoDasPartes(partes)).toBe('');
  });

  it('varias partes viram texto multilinha, que o parser rejeita', () => {
    expect(interpretarMensagem(textoDasPartes([{ text: 'escolha=a' }, { text: 'escolha=b' }])).tipo).toBe('invalido');
  });
});
