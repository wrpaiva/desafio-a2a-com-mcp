import { describe, expect, it } from 'vitest';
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
});
