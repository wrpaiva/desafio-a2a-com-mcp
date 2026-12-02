import { describe, expect, it } from 'vitest';
import { criarServicoSalas } from '../src/domain/index.js';
import { lerInstante } from '../src/domain/tempo.js';

describe('lerInstante', () => {
  it('converte offsets diferentes para o mesmo instante', () => {
    const a = lerInstante('2026-11-03T09:00:00-03:00');
    expect(a).toBe(Date.UTC(2026, 10, 3, 12, 0, 0));
    expect(lerInstante('2026-11-03T12:00:00Z')).toBe(a);
    expect(lerInstante('2026-11-03T12:00:00.000Z')).toBe(a);
    expect(lerInstante('2026-11-03T14:00:00+02:00')).toBe(a);
    expect(lerInstante('2026-11-03T09:00-03:00')).toBe(a);
  });

  it.each([
    '',
    'amanha',
    '2026-11-03',
    '2026-11-03T09:00:00', // sem offset: ambiguo
    '2026-13-03T09:00:00-03:00',
    '2026-02-30T09:00:00-03:00',
    '2026-11-03T24:00:00-03:00',
    '2026-11-03T09:60:00-03:00',
    '2026-11-03T09:00:00-25:00',
    ' 2026-11-03T09:00:00-03:00',
  ])('rejeita %j', (texto) => {
    expect(lerInstante(texto)).toBeUndefined();
  });

  describe('fracao de segundo (resolucao de ms)', () => {
    const base = Date.UTC(2026, 10, 3, 12, 0, 0);
    it('zeros alem do ms sao aceitos e equivalem ao valor em ms', () => {
      expect(lerInstante('2026-11-03T09:00:00.123000-03:00')).toBe(base + 123);
      expect(lerInstante('2026-11-03T09:00:00.123-03:00')).toBe(base + 123);
      expect(lerInstante('2026-11-03T09:00:00.0000-03:00')).toBe(base);
      expect(lerInstante('2026-11-03T09:00:00.500000-03:00')).toBe(base + 500);
      expect(lerInstante('2026-11-03T09:00:00.000000000Z')).toBe(Date.UTC(2026, 10, 3, 9, 0, 0));
      expect(lerInstante('2026-11-03T09:00:00.5-03:00')).toBe(base + 500);
      expect(lerInstante('2026-11-03T09:00:00.05-03:00')).toBe(base + 50);
    });

    it('fracao abaixo do ms: piso por padrao (baixo), teto com cima', () => {
      expect(lerInstante('2026-11-03T09:00:00.0005-03:00')).toBe(base);
      expect(lerInstante('2026-11-03T09:00:00.0005-03:00', 'baixo')).toBe(base);
      expect(lerInstante('2026-11-03T09:00:00.0005-03:00', 'cima')).toBe(base + 1);
      expect(lerInstante('2026-11-03T09:00:00.1234-03:00', 'baixo')).toBe(base + 123);
      expect(lerInstante('2026-11-03T09:00:00.1234-03:00', 'cima')).toBe(base + 124);
      expect(lerInstante('2026-11-03T09:00:00.999999999-03:00', 'cima')).toBe(base + 1000);
      expect(lerInstante('2026-11-03T09:00:00.000000001Z', 'cima')).toBe(Date.UTC(2026, 10, 3, 9, 0, 0, 1));
    });

    it('zeros alem do ms sao exatos nos dois sentidos', () => {
      for (const sentido of ['baixo', 'cima'] as const) {
        expect(lerInstante('2026-11-03T09:00:00.123000-03:00', sentido)).toBe(base + 123);
        expect(lerInstante('2026-11-03T09:00:00.000000000-03:00', sentido)).toBe(base);
        expect(lerInstante('2026-11-03T09:00:00.123-03:00', sentido)).toBe(base + 123);
        expect(lerInstante('2026-11-03T09:00:00-03:00', sentido)).toBe(base);
      }
    });

    it('teto que passa da meia-noite vira o dia seguinte (nao e data invalida)', () => {
      expect(lerInstante('2026-11-03T23:59:59.9995Z', 'cima')).toBe(Date.UTC(2026, 10, 4, 0, 0, 0));
      expect(lerInstante('2026-12-31T23:59:59.9999Z', 'cima')).toBe(Date.UTC(2027, 0, 1, 0, 0, 0));
    });
  });

  // Date.UTC mapeia anos 0-99 para 1900-1999; o parser nao pode herdar esse atalho.
  describe('anos 0000-0099 (calendario gregoriano proleptico)', () => {
    /** Instante esperado montado sem Date.UTC (que reinterpreta anos de 2 digitos). */
    const utc = (ano: number, mes: number, dia: number, hora = 0, minuto = 0): number => {
      const d = new Date(0);
      d.setUTCFullYear(ano, mes - 1, dia);
      d.setUTCHours(hora, minuto, 0, 0);
      return d.getTime();
    };

    it('0026 e 1926 sao instantes diferentes', () => {
      const a = lerInstante('0026-11-03T09:00:00-03:00');
      const b = lerInstante('1926-11-03T09:00:00-03:00');
      expect(a).toBe(utc(26, 11, 3, 12));
      expect(b).toBe(utc(1926, 11, 3, 12));
      expect(a).not.toBe(b);
    });

    it('0000-02-29 e valido (ano 0 e bissexto)', () => {
      expect(lerInstante('0000-02-29T12:00:00Z')).toBe(utc(0, 2, 29, 12));
    });

    it('0001-02-29 e invalido', () => {
      expect(lerInstante('0001-02-29T12:00:00Z')).toBeUndefined();
    });

    it('0099-12-31T23:59 faz o round-trip', () => {
      const t = lerInstante('0099-12-31T23:59:00Z');
      expect(t).toBe(utc(99, 12, 31, 23, 59));
      expect(new Date(t ?? Number.NaN).toISOString()).toBe('0099-12-31T23:59:00.000Z');
    });

    it('data de 2026 nao muda', () => {
      expect(lerInstante('2026-11-03T09:00:00.5-03:00')).toBe(Date.UTC(2026, 10, 3, 12, 0, 0, 500));
    });

    it('reserva em 0026 nao gera conflito falso em 1926', () => {
      const servico = criarServicoSalas();
      const r = servico.reservar({ sala: 'sala-aquario', inicio: '0026-11-03T09:00-03:00', fim: '0026-11-03T10:00-03:00', responsavel: 'Doc' });
      expect(r.tipo).toBe('criada');
      const d = servico.consultarDisponibilidade({ sala: 'sala-aquario', inicio: '1926-11-03T09:00-03:00', fim: '1926-11-03T10:00-03:00' });
      expect(d).toEqual({ livre: true, conflitos: [] });
    });
  });
});
