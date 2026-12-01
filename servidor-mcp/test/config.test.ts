import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { carregarConfig, ErroConfiguracao, MIN_BYTES_SEGREDO, PORTA_PADRAO } from '../src/config.js';

/** Segredo gerado no teste; nunca um valor real. */
const segredoValido = (bytes = MIN_BYTES_SEGREDO): string => randomBytes(bytes).toString('hex');

function erroDe(fn: () => unknown): ErroConfiguracao {
  try {
    fn();
  } catch (e) {
    if (e instanceof ErroConfiguracao) return e;
    throw e;
  }
  throw new Error('esperava ErroConfiguracao');
}

describe('carregarConfig (servidor-mcp)', () => {
  it('usa a porta padrao 7301 quando MCP_PORT nao esta definida', () => {
    const config = carregarConfig({ REQUEST_STATE_SECRET: segredoValido() });
    expect(config.porta).toBe(PORTA_PADRAO);
    expect(PORTA_PADRAO).toBe(7301);
  });

  it('aceita MCP_PORT do ambiente', () => {
    const config = carregarConfig({ MCP_PORT: '8123', REQUEST_STATE_SECRET: segredoValido() });
    expect(config.porta).toBe(8123);
  });

  it.each(['abc', '0', '70000', '-1', '12.5'])('rejeita MCP_PORT invalida %j', (porta) => {
    expect(() => carregarConfig({ MCP_PORT: porta, REQUEST_STATE_SECRET: segredoValido() })).toThrow(
      ErroConfiguracao,
    );
  });

  it('rejeita segredo ausente', () => {
    expect(erroDe(() => carregarConfig({})).message).toMatch(/REQUEST_STATE_SECRET ausente/);
  });

  it('rejeita segredo vazio', () => {
    expect(erroDe(() => carregarConfig({ REQUEST_STATE_SECRET: '' })).message).toMatch(/ausente/);
  });

  it('rejeita segredo curto demais (31 bytes) sem expor o valor', () => {
    const curto = segredoValido(MIN_BYTES_SEGREDO - 1);
    const erro = erroDe(() => carregarConfig({ REQUEST_STATE_SECRET: curto }));
    expect(erro.message).toMatch(/curto demais/);
    expect(erro.message).not.toContain(curto);
  });

  it('rejeita segredo nao hexadecimal sem expor o valor', () => {
    const naoHex = 'z'.repeat(MIN_BYTES_SEGREDO * 2);
    const erro = erroDe(() => carregarConfig({ REQUEST_STATE_SECRET: naoHex }));
    expect(erro.message).toMatch(/hexadecimal/);
    expect(erro.message).not.toContain(naoHex);
  });

  it('rejeita segredo hex com numero impar de digitos', () => {
    const impar = `${segredoValido()}a`;
    expect(erroDe(() => carregarConfig({ REQUEST_STATE_SECRET: impar })).message).toMatch(/par/);
  });

  it('aceita segredo hex de 32 bytes e devolve os bytes', () => {
    const hex = segredoValido();
    const config = carregarConfig({ REQUEST_STATE_SECRET: hex });
    expect(config.requestStateSecret).toHaveLength(MIN_BYTES_SEGREDO);
    expect(Buffer.from(config.requestStateSecret).toString('hex')).toBe(hex);
  });

  it('aceita segredo maior que 32 bytes', () => {
    const config = carregarConfig({ REQUEST_STATE_SECRET: segredoValido(64) });
    expect(config.requestStateSecret).toHaveLength(64);
  });
});

describe('carregarConfig nao expoe o segredo', () => {
  it('omite a chave em JSON.stringify, util.inspect e spread', async () => {
    const { inspect } = await import('node:util');
    const hex = 'ab'.repeat(MIN_BYTES_SEGREDO);
    const config = carregarConfig({ REQUEST_STATE_SECRET: hex });
    expect(config.requestStateSecret).toHaveLength(MIN_BYTES_SEGREDO);
    expect(JSON.stringify(config)).not.toContain('requestStateSecret');
    expect(inspect(config)).not.toContain('requestStateSecret');
    expect(Object.keys({ ...config })).toEqual(['porta']);
  });
});
