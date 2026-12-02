/**
 * Harness e2e caixa-preta: sobe `node servidor-mcp/dist/main.js` como processo filho
 * numa porta efemera livre, com um segredo gerado na hora (nunca gravado em disco),
 * e so o considera pronto quando o PROPRIO filho loga "ouvindo em" (porta aceitando conexao
 * nao basta: entre escolher a porta e o bind, outro processo pode pega-la),
 * e fala com ele por `fetch` cru, espelhando o validador (headers derivados do corpo,
 * id novo a cada request, nenhum initialize, nenhuma sessao).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

export const PROTOCOLO = '2026-07-28';
export const CAP_FORM = { elicitation: { form: {} } } as const;
export const DIA = '2026-11-03';

const RAIZ = fileURLToPath(new URL('../../../', import.meta.url));
const MAIN = fileURLToPath(new URL('../../dist/main.js', import.meta.url));

export const h = (hora: string): string => `${DIA}T${hora}:00-03:00`;

export function novoSegredo(): string {
  return randomBytes(32).toString('hex');
}

export function novoTraceparent(): { traceparent: string; traceId: string } {
  const traceId = randomBytes(16).toString('hex');
  return { traceId, traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01` };
}

async function portaLivre(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const porta = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(porta));
    });
  });
}

function aceitaConexao(porta: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host: '127.0.0.1', port: porta });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
  });
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RespostaMcp {
  status: number;
  // Corpo JSON cru; o teste inspeciona campos dinamicamente.
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  bruto: string;
  id: string | number;
}

export interface OpcoesMcp {
  /** Capabilities do cliente; padrao: elicitation form. */
  capabilities?: Record<string, unknown>;
  omitir?: 'protocolVersion' | 'clientCapabilities';
  traceparent?: string;
  /** Sobrescreve/remove headers derivados do corpo (null remove). */
  headers?: Record<string, string | null>;
  id?: string | number;
}

let contadorId = 0;
/** Ids frescos, alternando string hex (como o validador) e numero. */
function novoId(): string | number {
  contadorId += 1;
  return contadorId % 2 === 0 ? 1000 + contadorId : randomBytes(6).toString('hex');
}

/** Tentativas com porta nova quando a porta efemera escolhida foi tomada antes do bind. */
const TENTATIVAS_PORTA = 3;

/** Falha de subida: o filho saiu antes de logar "ouvindo em". */
class SaidaPrematura extends Error {
  constructor(
    readonly portaEmUso: boolean,
    stderr: string,
  ) {
    super(`servidor-mcp saiu antes de ficar pronto; stderr:\n${stderr}`);
  }
}

export class ServidorMcp {
  private portaAtual: number;
  readonly segredo: string;
  private proc: ChildProcess | undefined;
  private saida = '';
  private erro = '';

  private constructor(porta: number, segredo: string) {
    this.portaAtual = porta;
    this.segredo = segredo;
  }

  get porta(): number {
    return this.portaAtual;
  }

  static async iniciar(segredo = novoSegredo(), porta?: number): Promise<ServidorMcp> {
    // Porta fixada por quem chama: uma tentativa so (EADDRINUSE e erro de quem chamou).
    if (porta !== undefined) {
      const s = new ServidorMcp(porta, segredo);
      await s.subir();
      return s;
    }
    const s = new ServidorMcp(await portaLivre(), segredo);
    for (let tentativa = 1; ; tentativa += 1) {
      try {
        await s.subir();
        return s;
      } catch (e) {
        // Corrida (TOCTOU): a porta efemera foi tomada entre o close e o bind do filho.
        if (!(e instanceof SaidaPrematura && e.portaEmUso) || tentativa >= TENTATIVAS_PORTA) throw e;
        s.portaAtual = await portaLivre();
      }
    }
  }

  get url(): string {
    return `http://127.0.0.1:${this.porta}/mcp`;
  }

  /** stderr acumulado de todas as encarnacoes do processo. */
  get stderr(): string {
    return this.erro;
  }

  get stdout(): string {
    return this.saida;
  }

  private async subir(segredo = this.segredo): Promise<void> {
    const env: NodeJS.ProcessEnv = { ...process.env, MCP_PORT: String(this.porta), REQUEST_STATE_SECRET: segredo };
    const proc = spawn(process.execPath, [MAIN], { cwd: RAIZ, env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    // So o stderr DESTA encarnacao decide a prontidao (o acumulado inclui as anteriores).
    let erroAtual = '';
    const pronto = `[servidor-mcp] ouvindo em http://localhost:${this.porta}/mcp\n`;
    const emUso = `porta ${this.porta} ja esta em uso`;
    proc.stdout?.setEncoding('utf8').on('data', (d: string) => (this.saida += d));
    try {
      await new Promise<void>((resolve, reject) => {
        const limite = setTimeout(() => reject(new Error(`servidor-mcp nao ficou pronto em 10s; stderr:\n${erroAtual}`)), 10_000);
        proc.stderr?.setEncoding('utf8').on('data', (d: string) => {
          this.erro += d;
          erroAtual += d;
          if (erroAtual.includes(pronto)) {
            clearTimeout(limite);
            resolve();
          }
        });
        // 'close' (nao 'exit'): garante que o stderr do filho ja foi todo lido.
        proc.once('close', () => {
          clearTimeout(limite);
          reject(new SaidaPrematura(erroAtual.includes(emUso), erroAtual));
        });
      });
    } catch (e) {
      await this.parar();
      throw e;
    }
  }

  async parar(): Promise<void> {
    const proc = this.proc;
    this.proc = undefined;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    const fim = new Promise<void>((r) => proc.once('exit', () => r()));
    proc.kill('SIGTERM');
    const t = setTimeout(() => proc.kill('SIGKILL'), 3000);
    await fim;
    clearTimeout(t);
    // Garante que a porta foi liberada antes de um restart.
    while (await aceitaConexao(this.porta)) await espera(25);
  }

  /** Mata o processo e sobe outro na MESMA porta, com o mesmo segredo (ou outro). */
  async reiniciar(segredo = this.segredo): Promise<void> {
    await this.parar();
    await this.subir(segredo);
  }

  async mcp(metodo: string, params: Record<string, unknown>, opcoes: OpcoesMcp = {}): Promise<RespostaMcp> {
    const meta: Record<string, unknown> = {
      'io.modelcontextprotocol/protocolVersion': PROTOCOLO,
      'io.modelcontextprotocol/clientCapabilities': opcoes.capabilities ?? CAP_FORM,
    };
    if (opcoes.traceparent) meta.traceparent = opcoes.traceparent;
    if (opcoes.omitir === 'protocolVersion') delete meta['io.modelcontextprotocol/protocolVersion'];
    if (opcoes.omitir === 'clientCapabilities') delete meta['io.modelcontextprotocol/clientCapabilities'];

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOLO,
      'Mcp-Method': metodo,
    };
    const nome = metodo === 'tools/call' ? params.name : metodo === 'resources/read' ? params.uri : undefined;
    if (typeof nome === 'string') headers['Mcp-Name'] = nome;
    for (const [k, v] of Object.entries(opcoes.headers ?? {})) {
      if (v === null) delete headers[k];
      else headers[k] = v;
    }

    const id = opcoes.id ?? novoId();
    const corpo = { jsonrpc: '2.0', id, method: metodo, params: { ...params, _meta: meta } };
    const r = await fetch(this.url, { method: 'POST', headers, body: JSON.stringify(corpo) });
    const bruto = await r.text();
    let body: RespostaMcp['body'];
    try {
      body = JSON.parse(bruto) as RespostaMcp['body'];
    } catch {
      body = { _bruto: bruto };
    }
    return { status: r.status, body, bruto, id };
  }

  chamar(nome: string, args: Record<string, unknown>, opcoes: OpcoesMcp = {}): Promise<RespostaMcp> {
    return this.mcp('tools/call', { name: nome, arguments: args }, opcoes);
  }

  reservar(sala: string, inicio: string, fim: string, responsavel = 'Validador', opcoes: OpcoesMcp = {}) {
    return this.chamar('reservar_sala', { sala, inicio, fim, responsavel }, opcoes);
  }

  retomar(
    args: { sala: string; inicio: string; fim: string; responsavel?: string },
    chave: string,
    resposta: Record<string, unknown>,
    estado: string,
    opcoes: OpcoesMcp = {},
  ) {
    const params = {
      name: 'reservar_sala',
      arguments: { responsavel: 'Validador', ...args },
      inputResponses: { [chave]: resposta },
      requestState: estado,
    };
    return this.mcp('tools/call', params, opcoes);
  }

  consultar(sala: string, inicio: string, fim: string) {
    return this.chamar('consultar_disponibilidade', { sala, inicio, fim });
  }
}

/** Mesma adulteracao do validador: troca os 6 ultimos caracteres. */
export function adulterar(estado: string): string {
  return estado.slice(0, -6) + (estado.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA');
}
