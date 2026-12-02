/**
 * Apoio dos testes e2e do agente: sobe um `dist/main.js` como processo filho numa porta efemera.
 *
 * `portaLivre` tem corrida inevitavel (TOCTOU): a porta e liberada antes de o filho abri-la e
 * outro processo pode pega-la nesse intervalo. Por isso a prontidao NAO e "a porta aceita
 * conexao" (quem aceita pode ser o intruso): esperamos a linha de log do PROPRIO filho, que so
 * e escrita no callback do `listen` e traz a porta. Se o filho sair por EADDRINUSE, tenta de
 * novo com outra porta (limitado).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

export const RAIZ = fileURLToPath(new URL('../../../', import.meta.url));

/** Porta efemera que estava livre no instante da consulta (sem garantia depois). */
export function portaLivre(): Promise<number> {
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

export interface Processo {
  readonly proc: ChildProcess;
  readonly porta: number;
  /** stderr acumulado do filho. */
  readonly saida: () => string;
}

export interface OpcoesSubida {
  /** Caminho do `dist/main.js`. */
  readonly main: string;
  /** Ambiente do filho para a porta sorteada. */
  readonly env: (porta: number) => NodeJS.ProcessEnv;
  /** Trecho que so o proprio filho escreve no stderr quando esta ouvindo nesta porta. */
  readonly pronto: (porta: number) => string;
  readonly tentativas?: number;
  readonly prazoMs?: number;
}

type Desfecho = { tipo: 'pronto' } | { tipo: 'saiu'; codigo: number | null } | { tipo: 'prazo' };

/** Espera a linha de prontidao, a saida do filho ou o prazo, o que vier primeiro. */
function aguardar(proc: ChildProcess, saida: () => string, marca: string, prazoMs: number): Promise<Desfecho> {
  return new Promise((resolve) => {
    const fim = (d: Desfecho): void => {
      clearTimeout(t);
      proc.stderr?.off('data', aoDado);
      proc.off('exit', aoSair);
      resolve(d);
    };
    const aoDado = (): void => {
      if (saida().includes(marca)) fim({ tipo: 'pronto' });
    };
    const aoSair = (codigo: number | null): void => fim({ tipo: 'saiu', codigo });
    const t = setTimeout(() => fim({ tipo: 'prazo' }), prazoMs);
    proc.stderr?.on('data', aoDado);
    proc.once('exit', aoSair);
    aoDado();
  });
}

export async function subirProcesso(opcoes: OpcoesSubida): Promise<Processo> {
  const tentativas = opcoes.tentativas ?? 3;
  let ultimo = '';
  for (let i = 0; i < tentativas; i++) {
    const porta = await portaLivre();
    const proc = spawn(process.execPath, [opcoes.main], { cwd: RAIZ, env: opcoes.env(porta), stdio: ['ignore', 'ignore', 'pipe'] });
    let erro = '';
    proc.stderr?.setEncoding('utf8').on('data', (d: string) => (erro += d));
    const saida = (): string => erro;
    const desfecho = await aguardar(proc, saida, opcoes.pronto(porta), opcoes.prazoMs ?? 10_000);
    if (desfecho.tipo === 'pronto') return { proc, porta, saida };
    if (desfecho.tipo === 'prazo') {
      proc.kill('SIGKILL');
      throw new Error(`${opcoes.main} nao ficou pronto em ${opcoes.prazoMs ?? 10_000} ms:\n${erro}`);
    }
    ultimo = erro;
    // Porta roubada entre portaLivre e o listen do filho: tenta outra.
    if (!/EADDRINUSE|ja esta em uso/.test(erro)) throw new Error(`${opcoes.main} saiu no boot (codigo ${String(desfecho.codigo)}):\n${erro}`);
  }
  throw new Error(`${opcoes.main}: porta em uso em ${tentativas} tentativas:\n${ultimo}`);
}

export async function pararProcesso(p: Processo): Promise<void> {
  if (p.proc.exitCode !== null || p.proc.signalCode !== null) return;
  const fim = new Promise<void>((r) => p.proc.once('exit', () => r()));
  p.proc.kill('SIGTERM');
  const t = setTimeout(() => p.proc.kill('SIGKILL'), 3000);
  await fim;
  clearTimeout(t);
}
