/**
 * Porta ocupada (EADDRINUSE): main.js sai com codigo 1 e mensagem clara, sem vazar o segredo;
 * o harness falha rapido (em vez de falar com o processo errado) quando a porta foi fixada.
 */
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { novoSegredo, ServidorMcp } from './harness.js';

const RAIZ = fileURLToPath(new URL('../../../', import.meta.url));
const MAIN = fileURLToPath(new URL('../../dist/main.js', import.meta.url));

const ocupados: Server[] = [];

/** Ocupa uma porta efemera e devolve o numero; liberada no afterEach. */
async function ocuparPorta(): Promise<number> {
  const srv = createServer();
  ocupados.push(srv);
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, () => resolve());
  });
  const addr = srv.address();
  if (typeof addr !== 'object' || !addr) throw new Error('sem endereco');
  return addr.port;
}

afterEach(async () => {
  await Promise.all(ocupados.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

describe('porta em uso', () => {
  it('main.js sai com 1 e mensagem exata, sem imprimir o segredo', async () => {
    const porta = await ocuparPorta();
    const segredo = novoSegredo();
    const env: NodeJS.ProcessEnv = { ...process.env, MCP_PORT: String(porta), REQUEST_STATE_SECRET: segredo };
    const proc = spawn(process.execPath, [MAIN], { cwd: RAIZ, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let saida = '';
    let erro = '';
    proc.stdout.setEncoding('utf8').on('data', (d: string) => (saida += d));
    proc.stderr.setEncoding('utf8').on('data', (d: string) => (erro += d));
    const codigo = await new Promise<number | null>((resolve) => proc.once('close', (c) => resolve(c)));

    expect(codigo).toBe(1);
    // O SDK pode emitir avisos antes; a linha do erro de bind e exata e e a ultima.
    const linhas = erro.trimEnd().split('\n');
    expect(linhas.at(-1)).toBe(`[servidor-mcp] erro ao abrir o servidor HTTP: porta ${porta} ja esta em uso`);
    expect(erro).not.toContain('    at '); // sem stack trace
    expect(erro + saida).not.toContain(segredo);
  });

  it('harness com porta fixa ocupada falha rapido com o stderr do filho', async () => {
    const porta = await ocuparPorta();
    const inicio = Date.now();
    await expect(ServidorMcp.iniciar(novoSegredo(), porta)).rejects.toThrow(`porta ${porta} ja esta em uso`);
    expect(Date.now() - inicio).toBeLessThan(5000);
  });
});
