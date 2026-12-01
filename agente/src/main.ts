/**
 * Ponto de entrada do agente A2A.
 *
 * Fase 01: placeholder. Responde 501 em /a2a e /.well-known/agent-card.json.
 * Card, handlers JSON-RPC, Task store e ponte MCP entram nas fases 04-06.
 */
import { createServer } from 'node:http';
import { carregarConfig, ErroConfiguracao, type ConfigAgente } from './config.js';

const CAMINHOS_PLACEHOLDER = new Set(['/a2a', '/.well-known/agent-card.json']);

function iniciar(config: ConfigAgente): void {
  const servidor = createServer((req, res) => {
    const caminho = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (CAMINHOS_PLACEHOLDER.has(caminho)) {
      res.writeHead(501, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ erro: 'nao implementado (fase 01)' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ erro: 'nao encontrado' }));
  });

  servidor.listen(config.porta, () => {
    process.stderr.write(
      `[agente] ouvindo em http://localhost:${config.porta}/a2a (MCP: ${config.mcpUrl.href})\n`,
    );
  });

  const encerrar = (sinal: NodeJS.Signals): void => {
    process.stderr.write(`[agente] ${sinal} recebido, encerrando\n`);
    servidor.close(() => process.exit(0));
  };
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);
}

try {
  iniciar(carregarConfig());
} catch (erro) {
  if (erro instanceof ErroConfiguracao) {
    process.stderr.write(`[agente] erro de configuracao: ${erro.message}\n`);
    process.exit(1);
  }
  throw erro;
}
