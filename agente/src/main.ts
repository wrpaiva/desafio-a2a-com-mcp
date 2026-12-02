/**
 * Ponto de entrada do agente A2A.
 *
 * config -> cliente MCP (HTTP real) -> nucleo (Tasks + ponte MCP) -> servidor A2A (node:http).
 * No boot, conecta e faz `tools/list` no MCP sem traceparent (com retry/backoff), para o
 * probe `server/discover` do SDK nao cair dentro da primeira Task.
 */
import { criarAgentCard } from './a2a/card.js';
import { iniciarDescobertaMcp, servicoAposDescoberta } from './a2a/descoberta.js';
import { criarServidorA2A } from './a2a/servidor.js';
import { criarServicoAgente } from './bridge/index.js';
import { carregarConfig, ErroConfiguracao, type ConfigAgente } from './config.js';
import { criarClienteMcp } from './mcp/cliente.js';
import { logAgente, type FuncaoLog } from './observability/traceparent.js';

const PRAZO_ENCERRAMENTO_MS = 5000;

function iniciar(config: ConfigAgente): void {
  const log: FuncaoLog = (evento, campos) => logAgente(evento, campos);
  const clienteMcp = criarClienteMcp({ url: config.mcpUrl });
  const encerramento = new AbortController();

  const descoberta = iniciarDescobertaMcp({ clienteMcp, log, sinal: encerramento.signal });
  const nucleo = criarServicoAgente({ clienteMcp, log });
  const servidor = criarServidorA2A({
    servico: servicoAposDescoberta(nucleo, descoberta),
    card: criarAgentCard(config.urlPublica),
    log,
  });

  servidor.listen(config.porta, () => {
    log('agente.ouvindo', {
      a2a: `http://localhost:${config.porta}/a2a`,
      card: `http://localhost:${config.porta}/.well-known/agent-card.json`,
      urlPublica: config.urlPublica.href,
      mcp: config.mcpUrl.href,
    });
  });
  servidor.on('error', (erro: NodeJS.ErrnoException) => {
    if (erro.code === 'EADDRINUSE') {
      process.stderr.write(
        `[agente] erro: a porta ${config.porta} ja esta em uso (EADDRINUSE); encerre o outro processo ou defina AGENTE_PORT\n`,
      );
    } else {
      log('agente.erro_http', { motivo: erro.message, codigo: erro.code });
    }
    process.exit(1);
  });

  const encerrar = (sinal: NodeJS.Signals): void => {
    log('agente.encerrando', { sinal });
    encerramento.abort();
    servidor.close(() => process.exit(0));
    servidor.closeIdleConnections();
    setTimeout(() => {
      servidor.closeAllConnections();
      process.exit(0);
    }, PRAZO_ENCERRAMENTO_MS).unref();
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
