/**
 * Ponto de entrada do servidor-mcp.
 *
 * Fase 01: placeholder. Escuta na porta configurada e responde 501 em /mcp.
 * O transporte MCP (SDK oficial, Streamable HTTP stateless) entra na fase 02.
 */
import { createServer } from 'node:http';
import { carregarConfig, ErroConfiguracao, type ConfigServidorMcp } from './config.js';

function iniciar(config: ConfigServidorMcp): void {
  const servidor = createServer((req, res) => {
    const caminho = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (caminho === '/mcp') {
      res.writeHead(501, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ erro: 'nao implementado (fase 01)' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ erro: 'nao encontrado' }));
  });

  servidor.listen(config.porta, () => {
    process.stderr.write(`[servidor-mcp] ouvindo em http://localhost:${config.porta}/mcp\n`);
  });

  const encerrar = (sinal: NodeJS.Signals): void => {
    process.stderr.write(`[servidor-mcp] ${sinal} recebido, encerrando\n`);
    servidor.close(() => process.exit(0));
  };
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);
}

try {
  iniciar(carregarConfig());
} catch (erro) {
  if (erro instanceof ErroConfiguracao) {
    process.stderr.write(`[servidor-mcp] erro de configuracao: ${erro.message}\n`);
    process.exit(1);
  }
  throw erro;
}
