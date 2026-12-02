import { describe, expect, it } from 'vitest';
import { criarServicoSalas, ErroDominio, MENSAGENS, type PedidoIntervalo } from '../src/domain/index.js';

const DIA = '2026-11-03';
const h = (hhmm: string, dia = DIA, offset = '-03:00') => `${dia}T${hhmm}:00${offset}`;
const pedido = (sala: string, ini: string, fim: string): PedidoIntervalo => ({ sala, inicio: h(ini), fim: h(fim) });
const reserva = (sala: string, ini: string, fim: string, responsavel = 'Doc') => ({ ...pedido(sala, ini, fim), responsavel });

function mensagemDe(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof ErroDominio) return e.message;
    throw e;
  }
  throw new Error('esperava ErroDominio');
}

describe('listarSalas', () => {
  it('CT-001: devolve as cinco salas originais', () => {
    const salas = criarServicoSalas().listarSalas();
    expect(salas).toHaveLength(5);
    expect(salas[0]).toEqual({ id: 'sala-aquario', nome: 'Aquario', capacidade: 4, recursos: ['tv'] });
    expect(salas.map((s) => s.id)).toEqual(['sala-aquario', 'sala-porao', 'sala-garagem', 'sala-fusca', 'sala-mirante']);
  });
});

describe('validacoes (consultarDisponibilidade e reservar)', () => {
  const casos: [string, PedidoIntervalo, string][] = [
    ['CT-002: sala inexistente', pedido('sala-delorean', '09:00', '10:00'), MENSAGENS.salaInexistente('sala-delorean')],
    ['CT-003: inicio as 07:59', pedido('sala-porao', '07:59', '09:00'), MENSAGENS.foraDaJanela],
    ['CT-004: fim as 20:01', pedido('sala-porao', '19:00', '20:01'), MENSAGENS.foraDaJanela],
    ['CT-006: duracao 2h01', pedido('sala-porao', '09:00', '11:01'), MENSAGENS.duracao],
    ['CT-007: inicio igual ao fim', pedido('sala-porao', '09:00', '09:00'), MENSAGENS.intervalo],
    ['CT-008: inicio posterior ao fim', pedido('sala-porao', '10:00', '09:00'), MENSAGENS.intervalo],
    ['fim no dia seguinte', { sala: 'sala-porao', inicio: h('19:00'), fim: h('09:00', '2026-11-04') }, MENSAGENS.foraDaJanela],
    ['inicio as 07:00 com fim as 08:30 via Z', { sala: 'sala-porao', inicio: '2026-11-03T10:00:00Z', fim: '2026-11-03T11:30:00Z' }, MENSAGENS.foraDaJanela],
    ['fim 20:01 via Z', { sala: 'sala-porao', inicio: '2026-11-03T22:00:00Z', fim: '2026-11-03T23:01:00Z' }, MENSAGENS.foraDaJanela],
    ['fim 1s depois das 20:00', { sala: 'sala-porao', inicio: h('19:00'), fim: '2026-11-03T20:00:01-03:00' }, MENSAGENS.foraDaJanela],
    ['fim 1ms depois das 20:00', { sala: 'sala-porao', inicio: h('19:00'), fim: '2026-11-03T20:00:00.001-03:00' }, MENSAGENS.foraDaJanela],
    ['inicio 1ms antes das 08:00', { sala: 'sala-porao', inicio: '2026-11-03T07:59:59.999-03:00', fim: h('09:00') }, MENSAGENS.foraDaJanela],
    ['duracao 2h + 1ms', { sala: 'sala-porao', inicio: h('09:00'), fim: '2026-11-03T11:00:00.001-03:00' }, MENSAGENS.duracao],
    ['duracao 2h + 0,5ms (fim arredonda para cima)', { sala: 'sala-porao', inicio: h('08:00'), fim: '2026-11-03T10:00:00.0005-03:00' }, MENSAGENS.duracao],
    ['fim 0,4ms depois das 20:00 (fim arredonda para cima)', { sala: 'sala-porao', inicio: h('19:00'), fim: '2026-11-03T20:00:00.0004-03:00' }, MENSAGENS.foraDaJanela],
    ['inicio 0,5ms antes das 08:00 (inicio arredonda para baixo)', { sala: 'sala-porao', inicio: '2026-11-03T07:59:59.9995-03:00', fim: h('09:00') }, MENSAGENS.foraDaJanela],
    ['duracao 2h + 0,1ms pelo inicio (inicio arredonda para baixo)', { sala: 'sala-porao', inicio: '2026-11-03T08:59:59.9999-03:00', fim: h('11:00') }, MENSAGENS.duracao],
    ['ISO invalido no inicio', { sala: 'sala-porao', inicio: 'ontem', fim: h('10:00') }, MENSAGENS.intervalo],
    ['ISO invalido no fim', { sala: 'sala-porao', inicio: h('09:00'), fim: '2026-11-03T10:00:00' }, MENSAGENS.intervalo],
    ['ordem: sala antes do intervalo', pedido('sala-x', '10:00', '09:00'), MENSAGENS.salaInexistente('sala-x')],
    ['ordem: intervalo antes da janela', pedido('sala-porao', '07:00', '06:00'), MENSAGENS.intervalo],
    ['ordem: janela antes da duracao', pedido('sala-porao', '06:00', '12:00'), MENSAGENS.foraDaJanela],
  ];

  it.each(casos)('%s (consultar)', (_nome, p, msg) => {
    expect(mensagemDe(() => criarServicoSalas().consultarDisponibilidade(p))).toBe(msg);
  });

  it.each(casos)('%s (reservar, sem criar)', (_nome, p, msg) => {
    const servico = criarServicoSalas();
    expect(mensagemDe(() => servico.reservar({ ...p, responsavel: 'Doc' }))).toBe(msg);
    expect(servico.consultarDisponibilidade(pedido('sala-porao', '08:00', '10:00')).livre).toBe(true);
  });

  it.each([
    ['08:00-10:00', '08:00', '10:00'],
    ['CT-005: 18:00-20:00 (2h exatas, fim 20:00)', '18:00', '20:00'],
    ['08:00-08:01', '08:00', '08:01'],
  ])('aceita %s', (_nome, ini, fim) => {
    const r = criarServicoSalas().reservar(reserva('sala-porao', ini, fim));
    expect(r.tipo).toBe('criada');
  });

  it('aceita fracao com zeros alem do ms exatamente nos limites (08:00-10:00.000000, fim 20:00:00.0000)', () => {
    const servico = criarServicoSalas();
    expect(servico.reservar({ sala: 'sala-porao', inicio: '2026-11-03T08:00:00.000000-03:00', fim: '2026-11-03T10:00:00.000000-03:00', responsavel: 'Doc' }).tipo).toBe('criada');
    expect(servico.reservar({ sala: 'sala-porao', inicio: h('18:00'), fim: '2026-11-03T20:00:00.0000-03:00', responsavel: 'Doc' }).tipo).toBe('criada');
  });

  it('fracao abaixo do ms no mesmo ms: piso/teto deixam o intervalo positivo (e o intervalo real tambem e)', () => {
    const servico = criarServicoSalas();
    const r = servico.reservar({ sala: 'sala-porao', inicio: '2026-11-03T09:00:00.0001-03:00', fim: '2026-11-03T09:00:00.0002-03:00', responsavel: 'Doc' });
    expect(r.tipo).toBe('criada');
    // guardado como recebido
    expect(r.tipo === 'criada' && [r.reserva.inicio, r.reserva.fim]).toEqual(['2026-11-03T09:00:00.0001-03:00', '2026-11-03T09:00:00.0002-03:00']);
  });

  it('sobreposicao conservadora: reserva existente com fracao abaixo do ms nao encolhe', () => {
    const servico = criarServicoSalas();
    // ocupa [09:00, 10:00:00.0005]: lido como [09:00, 10:00:00.001]
    expect(servico.reservar({ sala: 'sala-porao', inicio: h('09:00'), fim: '2026-11-03T10:00:00.0005-03:00', responsavel: 'A' }).tipo).toBe('criada');
    // comecar em 10:00:00.000 conflita (o fim real passa das 10:00)
    expect(servico.consultarDisponibilidade({ sala: 'sala-porao', inicio: h('10:00'), fim: h('11:00') }).livre).toBe(false);
    // 10:00:00.001 e adjacente ao teto: livre
    expect(servico.consultarDisponibilidade({ sala: 'sala-porao', inicio: '2026-11-03T10:00:00.001-03:00', fim: h('11:00') }).livre).toBe(true);
    // ocupa [12:00:00.9995, 13:00]: lido como [12:00:00.999, 13:00]; terminar em 12:00:00.999 e adjacente
    expect(servico.reservar({ sala: 'sala-porao', inicio: '2026-11-03T12:00:00.9995-03:00', fim: h('13:00'), responsavel: 'B' }).tipo).toBe('criada');
    expect(servico.consultarDisponibilidade({ sala: 'sala-porao', inicio: h('11:30'), fim: '2026-11-03T12:00:00.999-03:00' }).livre).toBe(true);
    expect(servico.consultarDisponibilidade({ sala: 'sala-porao', inicio: h('11:30'), fim: '2026-11-03T12:00:00.9991-03:00' }).livre).toBe(false);
  });

  it('CT-009: data no passado e permitida', () => {
    const r = criarServicoSalas().reservar({ sala: 'sala-porao', inicio: h('09:00', '2020-01-15'), fim: h('10:00', '2020-01-15'), responsavel: 'Doc' });
    expect(r.tipo).toBe('criada');
  });

  it('converte outros offsets para -03:00 (Z e +01:00)', () => {
    const servico = criarServicoSalas();
    // 11:00Z = 08:00-03:00 ; 23:00Z = 20:00-03:00
    expect(servico.reservar({ sala: 'sala-porao', inicio: '2026-11-03T11:00:00Z', fim: '2026-11-03T13:00:00Z', responsavel: 'A' }).tipo).toBe('criada');
    expect(servico.reservar({ sala: 'sala-porao', inicio: '2026-11-03T21:00:00Z', fim: '2026-11-03T23:00:00Z', responsavel: 'B' }).tipo).toBe('criada');
    // 12:00+01:00 = 08:00-03:00 de 2026-11-04
    expect(servico.reservar({ sala: 'sala-porao', inicio: '2026-11-04T12:00:00+01:00', fim: '2026-11-04T13:00:00+01:00', responsavel: 'C' }).tipo).toBe('criada');
    // 11:00+01:00 = 07:00-03:00
    expect(mensagemDe(() => servico.consultarDisponibilidade({ sala: 'sala-porao', inicio: '2026-11-04T11:00:00+01:00', fim: '2026-11-04T12:00:00+01:00' }))).toBe(MENSAGENS.foraDaJanela);
  });

  it('conflito compara instantes, nao strings (garagem 17:00Z-18:00Z = 14:00-15:00)', () => {
    const d = criarServicoSalas().consultarDisponibilidade({ sala: 'sala-garagem', inicio: '2026-11-03T17:00:00Z', fim: '2026-11-03T18:00:00Z' });
    expect(d.livre).toBe(false);
    expect(d.conflitos.map((c) => c.id)).toEqual(['res-0001']);
  });
});

describe('consultarDisponibilidade', () => {
  it('livre sem conflitos', () => {
    expect(criarServicoSalas().consultarDisponibilidade(pedido('sala-garagem', '09:00', '10:00'))).toEqual({ livre: true, conflitos: [] });
  });

  it.each([
    ['CT-010: adjacente antes (13:00-14:00)', '13:00', '14:00'],
    ['CT-010: adjacente depois (15:00-16:00)', '15:00', '16:00'],
  ])('%s nao conflita', (_n, ini, fim) => {
    expect(criarServicoSalas().consultarDisponibilidade(pedido('sala-garagem', ini, fim)).livre).toBe(true);
  });

  it.each([
    ['CT-011: parcial no inicio (13:30-14:30)', '13:30', '14:30'],
    ['CT-011: parcial no fim (14:30-15:30)', '14:30', '15:30'],
    ['CT-012: completa (14:00-15:00)', '14:00', '15:00'],
    ['CT-012: contem (13:00-15:00)', '13:00', '15:00'],
    ['CT-012: contida (14:15-14:45)', '14:15', '14:45'],
  ])('%s conflita com res-0001', (_n, ini, fim) => {
    const d = criarServicoSalas().consultarDisponibilidade(pedido('sala-garagem', ini, fim));
    expect(d.livre).toBe(false);
    expect(d.conflitos).toEqual([
      { id: 'res-0001', sala: 'sala-garagem', inicio: '2026-11-03T14:00:00-03:00', fim: '2026-11-03T15:00:00-03:00', responsavel: 'Marty' },
    ]);
  });

  it('reservas de outra sala ou outro dia nao conflitam', () => {
    const s = criarServicoSalas();
    expect(s.consultarDisponibilidade(pedido('sala-porao', '14:00', '15:00')).livre).toBe(true);
    expect(s.consultarDisponibilidade({ sala: 'sala-garagem', inicio: h('14:00', '2026-11-04'), fim: h('15:00', '2026-11-04') }).livre).toBe(true);
  });
});

describe('reservar', () => {
  it('CT-016: reserva livre e criada com res-0003, mantendo as strings recebidas', () => {
    const servico = criarServicoSalas();
    const p = { sala: 'sala-porao', inicio: '2026-11-03T12:00:00Z', fim: '2026-11-03T13:00:00Z', responsavel: 'Doc' };
    expect(servico.reservar(p)).toEqual({ tipo: 'criada', reserva: { id: 'res-0003', ...p } });
    expect(servico.reservar(reserva('sala-porao', '10:00', '11:00')).tipo).toBe('criada');
    const segunda = servico.reservar(reserva('sala-porao', '11:00', '12:00'));
    expect(segunda.tipo === 'criada' && segunda.reserva.id).toBe('res-0005');
  });

  it('reserva criada fica visivel para consultas seguintes', () => {
    const servico = criarServicoSalas();
    servico.reservar(reserva('sala-garagem', '09:00', '10:00', 'Ocupante'));
    const d = servico.consultarDisponibilidade(pedido('sala-garagem', '09:30', '10:30'));
    expect(d.livre).toBe(false);
    expect(d.conflitos.map((c) => c.responsavel)).toEqual(['Ocupante']);
    expect(servico.reservar(reserva('sala-garagem', '09:00', '10:00')).tipo).toBe('conflito');
  });

  it('conflito devolve alternativas (garagem 14-15 -> fusca, mirante) e nao cria nada', () => {
    const servico = criarServicoSalas();
    expect(servico.reservar(reserva('sala-garagem', '14:00', '15:00', 'Validador'))).toEqual({
      tipo: 'conflito',
      alternativas: ['sala-fusca', 'sala-mirante'],
    });
    const criada = servico.reservar(reserva('sala-porao', '09:00', '10:00'));
    expect(criada.tipo === 'criada' && criada.reserva.id).toBe('res-0003');
    expect(servico.consultarDisponibilidade(pedido('sala-garagem', '14:00', '15:00')).conflitos).toHaveLength(1);
  });

  it('CT-013: empate de capacidade ordenado por id (fusca 16-17 -> garagem, mirante)', () => {
    expect(criarServicoSalas().reservar(reserva('sala-fusca', '16:00', '17:00'))).toEqual({
      tipo: 'conflito',
      alternativas: ['sala-garagem', 'sala-mirante'],
    });
  });

  it('CT-013/CT-014: no maximo tres, capacidade asc e id asc (aquario -> porao, fusca, garagem)', () => {
    const servico = criarServicoSalas();
    servico.reservar(reserva('sala-aquario', '09:00', '10:00'));
    expect(servico.reservar(reserva('sala-aquario', '09:00', '10:00'))).toEqual({
      tipo: 'conflito',
      alternativas: ['sala-porao', 'sala-fusca', 'sala-garagem'],
    });
  });

  it('alternativas excluem salas ocupadas no intervalo e salas menores', () => {
    const servico = criarServicoSalas();
    // garagem 14:30-15:30 conflita com res-0001; fusca ocupada 16-17 nao interfere
    expect(servico.reservar(reserva('sala-garagem', '14:30', '15:30'))).toEqual({ tipo: 'conflito', alternativas: ['sala-fusca', 'sala-mirante'] });
    // garagem 15:30-16:30: livre
    expect(servico.reservar(reserva('sala-garagem', '15:30', '16:30')).tipo).toBe('criada');
    // fusca 16:00-17:00 agora: garagem ocupada 15:30-16:30, sobra mirante
    expect(servico.reservar(reserva('sala-fusca', '16:00', '17:00'))).toEqual({ tipo: 'conflito', alternativas: ['sala-mirante'] });
  });

  it('CT-015: sem alternativas lanca semAlternativa e nao cria', () => {
    const servico = criarServicoSalas();
    servico.reservar(reserva('sala-mirante', '14:00', '15:00')); // res-0003
    // mirante e a maior sala: ocupada, nao ha alternativa com capacidade >= 20
    expect(mensagemDe(() => servico.reservar(reserva('sala-mirante', '14:00', '15:00')))).toBe(MENSAGENS.semAlternativa);
    servico.reservar(reserva('sala-fusca', '14:00', '15:00')); // res-0004
    // garagem 14-15: fusca e mirante ocupadas, aquario e porao pequenas demais
    expect(mensagemDe(() => servico.reservar(reserva('sala-garagem', '14:00', '15:00')))).toBe(MENSAGENS.semAlternativa);
    const criada = servico.reservar(reserva('sala-porao', '09:00', '10:00'));
    expect(criada.tipo === 'criada' && criada.reserva.id).toBe('res-0005');
  });
});

describe('reservar com salaBase (retry MRTR: alternativas relativas ao pedido original)', () => {
  it('sala escolhida ocupada: alternativas usam a capacidade da salaBase, nao a da escolhida', () => {
    const servico = criarServicoSalas();
    servico.reservar(reserva('sala-mirante', '14:00', '15:00', 'Outro'));
    // sem salaBase: mirante (20) e a maior sala, nao ha alternativa
    expect(mensagemDe(() => servico.reservar(reserva('sala-mirante', '14:00', '15:00')))).toBe(MENSAGENS.semAlternativa);
    // com salaBase garagem (12): fusca (12) atende; garagem (base, ocupada) e mirante (ocupada) ficam de fora
    expect(servico.reservar(reserva('sala-mirante', '14:00', '15:00'), { salaBase: 'sala-garagem' })).toEqual({
      tipo: 'conflito',
      alternativas: ['sala-fusca'],
    });
  });

  it('nada livre com capacidade >= a da salaBase: semAlternativa', () => {
    const servico = criarServicoSalas();
    servico.reservar(reserva('sala-mirante', '14:00', '15:00', 'Outro'));
    servico.reservar(reserva('sala-fusca', '14:00', '15:00', 'Outro'));
    expect(mensagemDe(() => servico.reservar(reserva('sala-mirante', '14:00', '15:00'), { salaBase: 'sala-garagem' }))).toBe(
      MENSAGENS.semAlternativa,
    );
  });

  it('sala escolhida livre: cria nela, salaBase nao interfere', () => {
    const r = criarServicoSalas().reservar(reserva('sala-fusca', '14:00', '15:00'), { salaBase: 'sala-garagem' });
    expect(r.tipo === 'criada' && r.reserva.sala).toBe('sala-fusca');
  });

  it('validacoes continuam sobre o pedido, na mesma ordem; salaBase inexistente so pesa no conflito', () => {
    const servico = criarServicoSalas();
    expect(mensagemDe(() => servico.reservar(reserva('sala-x', '14:00', '15:00'), { salaBase: 'sala-y' }))).toBe(
      MENSAGENS.salaInexistente('sala-x'),
    );
    expect(mensagemDe(() => servico.reservar(reserva('sala-garagem', '15:00', '14:00'), { salaBase: 'sala-y' }))).toBe(
      MENSAGENS.intervalo,
    );
    expect(mensagemDe(() => servico.reservar(reserva('sala-garagem', '14:00', '15:00'), { salaBase: 'sala-y' }))).toBe(
      MENSAGENS.salaInexistente('sala-y'),
    );
  });
});

describe('politica', () => {
  it('extrai a versao da primeira linha e devolve o texto integral', () => {
    const p = criarServicoSalas().politica();
    expect(p.versao).toBe('2026-11-01');
    expect(p.texto.startsWith('versao: 2026-11-01\n')).toBe(true);
    expect(p.texto).toContain('Duracao maxima de 2 horas por reserva.');
  });
});

describe('alternativasPara (so leitura)', () => {
  it('devolve as alternativas atuais sem reservar nada; sem nenhuma, ErroDominio', () => {
    const servico = criarServicoSalas();
    const p = pedido('sala-garagem', '09:00', '10:00');
    const antes = servico.alternativasPara(p);
    expect(antes).toEqual(['sala-fusca', 'sala-mirante']);
    expect(servico.consultarDisponibilidade(p).livre).toBe(true);
    servico.reservar(reserva('sala-fusca', '09:00', '10:00'));
    expect(servico.alternativasPara(p)).toEqual(['sala-mirante']);
    servico.reservar(reserva('sala-mirante', '09:00', '10:00'));
    expect(mensagemDe(() => servico.alternativasPara(p))).toBe(MENSAGENS.semAlternativa);
    expect(mensagemDe(() => servico.alternativasPara(pedido('sala-x', '09:00', '10:00')))).toBe(MENSAGENS.salaInexistente('sala-x'));
  });
});
