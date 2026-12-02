/**
 * Ponto de entrada do servidor-mcp: Streamable HTTP stateless em /mcp (porta 7301).
 *
 * Unico lugar que liga o dominio real (criarServicoSalas) a camada MCP.
 */
import { carregarConfig, ErroConfiguracao, type ConfigServidorMcp } from './config.js';
import { criarServicoSalas } from './domain/index.js';
import { CAMINHO_MCP, criarServidorHttp } from './protocol/http.js';
import { criarCodecRequestState } from './protocol/request-state.js';
import { criarHandlerMcp } from './server.js';

function iniciar(config: ConfigServidorMcp): void {
  // Singletons do processo: estado de dominio e codec do requestState.
  const servico = criarServicoSalas();
  const codec = criarCodecRequestState(config.requestStateSecret);
  const handler = criarHandlerMcp({ servico, codec });
  const servidor = criarServidorHttp({ handler });

  // Falha de bind (EADDRINUSE, EACCES...): mensagem clara e exit 1, sem stack trace.
  const falhaAoAbrir = (erro: NodeJS.ErrnoException): void => {
    const motivo = erro.code === 'EADDRINUSE' ? `porta ${config.porta} ja esta em uso` : erro.message;
    process.stderr.write(`[servidor-mcp] erro ao abrir o servidor HTTP: ${motivo}\n`);
    process.exit(1);
  };
  servidor.once('error', falhaAoAbrir);

  servidor.listen(config.porta, () => {
    // Depois do bind, um erro do servidor nao e falha de inicializacao: so registra.
    servidor.off('error', falhaAoAbrir);
    servidor.on('error', (erro) => process.stderr.write(`[servidor-mcp] erro no servidor HTTP: ${erro.message}\n`));
    process.stderr.write(`[servidor-mcp] ouvindo em http://localhost:${config.porta}${CAMINHO_MCP}\n`);
  });

  const encerrar = (sinal: NodeJS.Signals): void => {
    process.stderr.write(`[servidor-mcp] ${sinal} recebido, encerrando\n`);
    // Para de aceitar conexoes antes de derrubar as abertas; sai quando tudo fechou.
    servidor.close(() => void handler.close().finally(() => process.exit(0)));
    servidor.closeAllConnections();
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
