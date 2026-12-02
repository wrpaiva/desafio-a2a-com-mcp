/**
 * Boot do agente (agente/dist/main.js) com a porta A2A ocupada: mensagem clara no stderr e
 * exit 1. Tambem cobre o apoio dos e2e: com a porta roubada, `subirProcesso` tenta outra.
 * Projeto agente-e2e (`npm run test:e2e`, que faz o build antes).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { pararProcesso, portaLivre, RAIZ, subirProcesso } from './apoio/processo.js';

const MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const TEM_BUILD = existsSync(MAIN);
if (!TEM_BUILD) {
  console.warn(`[agente-e2e] ${MAIN} ausente: rode "npm run build" (ou "npm run test:e2e"). Testes pulados.`);
}

/** Ocupa uma porta efemera em todas as interfaces (como o agente, que ouve sem host). */
function ocuparPorta(): Promise<{ srv: Server; porta: number }> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, () => {
      const addr = srv.address();
      resolve({ srv, porta: typeof addr === 'object' && addr ? addr.port : 0 });
    });
  });
}

/**
 * MCP inalcancavel (porta fechada, nunca a ocupada: um servidor TCP mudo prenderia a conexao
 * da descoberta): a descoberta em segundo plano so tenta de novo.
 */
const envAgente = (porta: number, mcpPorta: number): NodeJS.ProcessEnv => ({
  ...process.env,
  AGENTE_PORT: String(porta),
  MCP_URL: `http://127.0.0.1:${mcpPorta}/mcp`,
});

describe.skipIf(!TEM_BUILD)('agente com a porta A2A ocupada', () => {
  const ocupadas: Server[] = [];
  afterEach(async () => {
    await Promise.all(ocupadas.splice(0).map((s) => new Promise((r) => s.close(r))));
  });

  it('EADDRINUSE -> exit 1 com mensagem clara, sem stack trace', async () => {
    const { srv, porta } = await ocuparPorta();
    ocupadas.push(srv);
    const proc = spawn(process.execPath, [MAIN], { cwd: RAIZ, env: envAgente(porta, await portaLivre()), stdio: ['ignore', 'ignore', 'pipe'] });
    let erro = '';
    proc.stderr.setEncoding('utf8').on('data', (d: string) => (erro += d));
    const codigo = await new Promise<number | null>((resolve) => proc.once('exit', resolve));
    expect(codigo).toBe(1);
    expect(erro).toContain(
      `[agente] erro: a porta ${porta} ja esta em uso (EADDRINUSE); encerre o outro processo ou defina AGENTE_PORT\n`,
    );
    expect(erro).not.toMatch(/\n\s+at /);
  });

  it('subirProcesso: porta roubada antes do listen -> nova tentativa em outra porta', async () => {
    const { srv, porta: roubada } = await ocuparPorta();
    ocupadas.push(srv);
    const mcpPorta = await portaLivre();
    let tentativa = 0;
    const p = await subirProcesso({
      main: MAIN,
      // 1a tentativa forcada na porta ocupada; a 2a usa a porta sorteada.
      env: (porta) => envAgente(++tentativa === 1 ? roubada : porta, mcpPorta),
      pronto: (porta) => `a2a=http://localhost:${tentativa === 1 ? roubada : porta}/a2a`,
    });
    try {
      expect(tentativa).toBe(2);
      expect(p.porta).not.toBe(roubada);
      expect(p.saida()).toContain(`[agente] agente.ouvindo a2a=http://localhost:${p.porta}/a2a`);
    } finally {
      await pararProcesso(p);
    }
  });
});
