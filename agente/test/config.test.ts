import { describe, expect, it } from 'vitest';
import { carregarConfig, ErroConfiguracao, MCP_URL_PADRAO, PORTA_PADRAO } from '../src/config.js';

describe('carregarConfig (agente)', () => {
  it('usa os padroes quando o ambiente esta vazio', () => {
    const config = carregarConfig({});
    expect(config.porta).toBe(PORTA_PADRAO);
    expect(PORTA_PADRAO).toBe(7300);
    expect(config.mcpUrl.href).toBe(MCP_URL_PADRAO);
    expect(MCP_URL_PADRAO).toBe('http://localhost:7301/mcp');
  });

  it('aceita AGENTE_PORT e MCP_URL do ambiente', () => {
    const config = carregarConfig({ AGENTE_PORT: '9000', MCP_URL: 'http://127.0.0.1:9001/mcp' });
    expect(config.porta).toBe(9000);
    expect(config.mcpUrl.href).toBe('http://127.0.0.1:9001/mcp');
  });

  it.each(['abc', '0', '65536', ' 12x'])('rejeita AGENTE_PORT invalida %j', (porta) => {
    expect(() => carregarConfig({ AGENTE_PORT: porta })).toThrow(ErroConfiguracao);
  });

  it.each(['nao-e-url', 'ftp://localhost/mcp'])('rejeita MCP_URL invalida %j', (url) => {
    expect(() => carregarConfig({ MCP_URL: url })).toThrow(ErroConfiguracao);
  });

  it('nao le REQUEST_STATE_SECRET (o segredo pertence ao servidor-mcp)', () => {
    const config = carregarConfig({ REQUEST_STATE_SECRET: 'qualquer' });
    expect(Object.keys(config).sort()).toEqual(['mcpUrl', 'porta', 'urlPublica']);
  });

  it('AGENTE_URL_PUBLICA: padrao derivado da porta, ou valor do ambiente', () => {
    expect(carregarConfig({}).urlPublica.href).toBe('http://localhost:7300/a2a');
    expect(carregarConfig({ AGENTE_PORT: '9000' }).urlPublica.href).toBe('http://localhost:9000/a2a');
    expect(carregarConfig({ AGENTE_URL_PUBLICA: 'https://salas.example/a2a' }).urlPublica.href).toBe(
      'https://salas.example/a2a',
    );
  });

  it.each(['nao-e-url', 'ftp://x/a2a'])('rejeita AGENTE_URL_PUBLICA invalida %j', (url) => {
    expect(() => carregarConfig({ AGENTE_URL_PUBLICA: url })).toThrow(ErroConfiguracao);
  });
});
