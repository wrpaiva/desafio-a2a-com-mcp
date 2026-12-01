/**
 * Integracao: o cliente MCP do agente contra o servidor-mcp REAL (servidor-mcp/dist/main.js),
 * numa porta efemera, com segredo gerado na hora (so no ambiente do filho, nunca em disco).
 * Roda em `npm run test:e2e` (projeto agente-e2e), que faz o build antes.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { criarClienteMcp } from '../src/mcp/cliente.js';
import type { ClienteMcp, ResultadoTool } from '../src/mcp/contrato.js';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const MAIN = fileURLToPath(new URL('../../servidor-mcp/dist/main.js', import.meta.url));
const TEM_BUILD = existsSync(MAIN);
if (!TEM_BUILD) {
  console.warn(`[agente-e2e] ${MAIN} ausente: rode "npm run build" (ou "npm run test:e2e"). Testes pulados.`);
}

const h = (hora: string) => `2026-11-03T${hora}:00-03:00`;
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

function portaLivre(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const porta = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(porta));
    });
  });
}

function aceita(porta: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host: '127.0.0.1', port: porta });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
  });
}

interface Servidor {
  proc: ChildProcess;
  url: URL;
  stderr: () => string;
}

async function subirServidor(): Promise<Servidor> {
  const porta = await portaLivre();
  const env = { ...process.env, MCP_PORT: String(porta), REQUEST_STATE_SECRET: randomBytes(32).toString('hex') };
  const proc = spawn(process.execPath, [MAIN], { cwd: RAIZ, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let erro = '';
  proc.stderr?.setEncoding('utf8').on('data', (d: string) => (erro += d));
  const limite = Date.now() + 10_000;
  while (Date.now() < limite) {
    if (proc.exitCode !== null) throw new Error(`servidor-mcp saiu no boot:\n${erro}`);
    if (await aceita(porta)) return { proc, url: new URL(`http://127.0.0.1:${porta}/mcp`), stderr: () => erro };
    await espera(50);
  }
  proc.kill('SIGKILL');
  throw new Error(`servidor-mcp nao subiu em 10s:\n${erro}`);
}

async function pararServidor(s: Servidor): Promise<void> {
  if (s.proc.exitCode !== null || s.proc.signalCode !== null) return;
  const fim = new Promise<void>((r) => s.proc.once('exit', () => r()));
  s.proc.kill('SIGTERM');
  const t = setTimeout(() => s.proc.kill('SIGKILL'), 3000);
  await fim;
  clearTimeout(t);
}

function linhasMcp(stderr: string): string[] {
  return stderr.split('\n').filter((l) => l.startsWith('[mcp] ') && !l.includes('method=server/discover'));
}

const idDe = (linha: string | undefined) => /\bid=(\S+)/.exec(linha ?? '')?.[1];

describe.skipIf(!TEM_BUILD)('cliente MCP do agente x servidor-mcp real', () => {
  let servidor: Servidor;
  let cliente: ClienteMcp;
  const traceId = randomBytes(16).toString('hex');
  const tp = () => ({ traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01` });
  const pedido = { sala: 'sala-garagem', inicio: h('14:00'), fim: h('15:00'), responsavel: 'Marty' };

  beforeEach(async () => {
    servidor = await subirServidor();
    cliente = criarClienteMcp({ url: servidor.url });
  });

  afterEach(async () => {
    await pararServidor(servidor);
  });

  async function conflito(): Promise<Extract<ResultadoTool, { tipo: 'input_required' }>> {
    const r = await cliente.chamarTool('reservar_sala', pedido, tp());
    if (r.tipo !== 'input_required') throw new Error(`esperava input_required, veio ${JSON.stringify(r)}`);
    return r;
  }

  it('ciclo MRTR completo: descoberta -> politica -> conflito -> accept sala-mirante -> reservado', async () => {
    expect(await cliente.lerVersaoPolitica(tp())).toBe('2026-11-01');

    const r1 = await conflito();
    expect(r1.alternativas).toEqual(['sala-fusca', 'sala-mirante']);
    expect(r1.chave).not.toBe('');

    const r2 = await cliente.retomarTool(
      'reservar_sala',
      pedido,
      r1.chave,
      { action: 'accept', content: { sala: 'sala-mirante' } },
      r1.requestState,
      tp(),
    );
    expect(r2).toMatchObject({ tipo: 'completo', isError: false });
    if (r2.tipo !== 'completo') return;
    expect(r2.estruturado).toMatchObject({ reservado: true, sala: 'sala-mirante', politica: '2026-11-01' });
    expect(JSON.parse(r2.texto)).toEqual(r2.estruturado);

    const linhas = linhasMcp(servidor.stderr());
    const metodos = linhas.map((l) => /method=(\S+)/.exec(l)?.[1]);
    expect(metodos).toEqual(['resources/read', 'tools/list', 'tools/call', 'tools/call']);
    const chamadas = linhas.filter((l) => l.includes('method=tools/call'));
    expect(idDe(chamadas[0])).not.toBe(idDe(chamadas[1]));
    for (const l of linhas) expect(l).toContain(`traceparent=00-${traceId}-`);
  });

  it('decline conclui sem reservar', async () => {
    const r1 = await conflito();
    const r2 = await cliente.retomarTool('reservar_sala', pedido, r1.chave, { action: 'decline' }, r1.requestState);
    expect(r2).toMatchObject({ tipo: 'completo', isError: false, estruturado: { reservado: false } });
  });

  it('sala livre reserva direto, sem input_required', async () => {
    const r = await cliente.chamarTool('reservar_sala', { sala: 'sala-aquario', inicio: h('10:00'), fim: h('11:00'), responsavel: 'Doc' });
    expect(r).toMatchObject({ tipo: 'completo', isError: false, estruturado: { reservado: true, sala: 'sala-aquario' } });
  });

  it('erro de regra vem como isError com a mensagem exata', async () => {
    const r = await cliente.chamarTool('reservar_sala', { sala: 'sala-aquario', inicio: h('09:00'), fim: h('12:00'), responsavel: 'Doc' });
    expect(r).toEqual({ tipo: 'completo', isError: true, texto: 'Duracao acima do limite: a politica permite no maximo 2 horas' });
  });

  it('requestState adulterado no retry vira ErroMcp -32602', async () => {
    const r1 = await conflito();
    const adulterado = r1.requestState.slice(0, -6) + (r1.requestState.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA');
    await expect(
      cliente.retomarTool('reservar_sala', pedido, r1.chave, { action: 'decline' }, adulterado),
    ).rejects.toMatchObject({ name: 'ErroMcp', codigo: -32602 });
  });
});
