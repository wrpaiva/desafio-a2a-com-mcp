/**
 * Harness e2e de SISTEMA (caixa-preta): sobe os DOIS processos reais a partir do dist
 * (`node servidor-mcp/dist/main.js` e `node agente/dist/main.js`) em portas efemeras
 * livres, com um REQUEST_STATE_SECRET aleatorio gerado em memoria (nunca em disco).
 * Captura o stderr dos dois, espera a prontidao (linha "ouvindo" de cada processo, depois
 * card 200 + descoberta MCP do boot concluida), troca de porta se ela foi tomada entre o
 * sorteio e o bind (EADDRINUSE, tentativas limitadas) e reinicia o MCP com o mesmo segredo
 * quando o teste pede.
 *
 * Clientes por `fetch` cru: A2A JSON-RPC (POST /a2a) e MCP (POST /mcp, headers
 * derivados do corpo, `_meta` stateless em todo request, como o validador).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

export const PROTOCOLO = '2026-07-28';
export const CAP_FORM = { elicitation: { form: {} } } as const;
export const DIA = '2026-11-03';
export const h = (hora: string, dia = DIA): string => `${dia}T${hora}:00-03:00`;

const RAIZ = fileURLToPath(new URL('../', import.meta.url));
export const MAIN_MCP = fileURLToPath(new URL('../servidor-mcp/dist/main.js', import.meta.url));
export const MAIN_AGENTE = fileURLToPath(new URL('../agente/dist/main.js', import.meta.url));
export const TEM_BUILD = existsSync(MAIN_MCP) && existsSync(MAIN_AGENTE);

/** Formato do requestState do servidor (`v1.<payload b64url>.<mac b64url>`), longo. */
export const PADRAO_REQUEST_STATE = /v1\.[A-Za-z0-9_-]{40,}(\.[A-Za-z0-9_-]+)?/;

export const espera = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function novoSegredo(): string {
  return randomBytes(32).toString('hex');
}

export function novoTraceparent(): { traceparent: string; traceId: string } {
  const traceId = randomBytes(16).toString('hex');
  return { traceId, traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01` };
}

export function portaLivre(): Promise<number> {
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

export function aceitaConexao(porta: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host: '127.0.0.1', port: porta });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
  });
}

/** Espera `cond()` virar verdadeira (polling), ou lanca com `descricao()` apos o prazo. */
export async function aguardar(cond: () => boolean | Promise<boolean>, prazoMs: number, descricao: () => string): Promise<void> {
  const limite = Date.now() + prazoMs;
  while (!(await cond())) {
    if (Date.now() > limite) throw new Error(`timeout (${prazoMs} ms): ${descricao()}`);
    await espera(25);
  }
}

/** Tentativas de subir um processo trocando de porta quando ela foi tomada (EADDRINUSE). */
const MAX_TENTATIVAS_PORTA = 3;
const PRAZO_BOOT_MS = 10_000;
/**
 * Saida de boot por porta ocupada: o agente escreve `EADDRINUSE`; o servidor-mcp escreve
 * `erro ao abrir o servidor HTTP: porta <n> ja esta em uso`.
 */
const PORTA_EM_USO = /EADDRINUSE|ja esta em uso/;

export interface OpcoesSubir {
  /**
   * Em EADDRINUSE, sorteia outra porta livre e tenta de novo (ate MAX_TENTATIVAS_PORTA).
   * `portaLivre()` solta a porta antes do filho fazer bind (TOCTOU): outro processo pode
   * pega-la nesse intervalo. So vale quando ninguem ainda depende da porta atual.
   */
  trocarPortaSeOcupada?: boolean;
  /** Portas que nao podem ser sorteadas na troca (ex.: a do outro processo). */
  evitar?: () => number[];
}

/**
 * Um processo node filho com stderr acumulado entre encarnacoes. Pronto = a linha de
 * "ouvindo" que o proprio main.ts escreve no stderr depois do `listen` (nao "a porta aceita
 * conexao", que outro processo na mesma porta tambem satisfaria). Se o filho sai antes
 * disso, falha na hora com o stderr.
 */
class Processo {
  private proc: ChildProcess | undefined;
  stderr = '';
  stdout = '';
  private portaAtual: number;

  constructor(
    private readonly rotulo: string,
    private readonly main: string,
    porta: number,
    /** Linha de prontidao no stderr desta encarnacao. */
    private readonly pronto: RegExp,
    private readonly env: (porta: number) => NodeJS.ProcessEnv,
  ) {
    this.portaAtual = porta;
  }

  get porta(): number {
    return this.portaAtual;
  }

  get vivo(): boolean {
    return this.proc !== undefined && this.proc.exitCode === null && this.proc.signalCode === null;
  }

  async subir(opcoes: OpcoesSubir = {}): Promise<void> {
    for (let tentativa = 1; ; tentativa++) {
      const resultado = await this.subirUmaVez();
      if (resultado === 'ok') return;
      if (!opcoes.trocarPortaSeOcupada || tentativa >= MAX_TENTATIVAS_PORTA) {
        throw new Error(`${this.rotulo}: porta ${this.portaAtual} em uso (EADDRINUSE) apos ${tentativa} tentativa(s); stderr:\n${this.stderr}`);
      }
      const evitar = opcoes.evitar?.() ?? [];
      let nova = await portaLivre();
      while (nova === this.portaAtual || evitar.includes(nova)) nova = await portaLivre();
      this.portaAtual = nova;
    }
  }

  /** 'ok' quando a linha de prontidao aparece; 'em-uso' se saiu por EADDRINUSE; senao lanca. */
  private subirUmaVez(): Promise<'ok' | 'em-uso'> {
    const inicioStderr = this.stderr.length;
    const desta = (): string => this.stderr.slice(inicioStderr);
    const proc = spawn(process.execPath, [this.main], {
      cwd: RAIZ,
      env: { ...process.env, ...this.env(this.portaAtual) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = proc;
    return new Promise((resolve, reject) => {
      let decidido = false;
      const decidir = (acao: () => void): void => {
        if (decidido) return;
        decidido = true;
        clearTimeout(prazo);
        acao();
      };
      const prazo = setTimeout(() => {
        decidir(() => {
          proc.kill('SIGKILL');
          reject(new Error(`timeout (${PRAZO_BOOT_MS} ms): ${this.rotulo} nao escreveu a linha de prontidao ${String(this.pronto)}; stderr:\n${desta()}`));
        });
      }, PRAZO_BOOT_MS);
      proc.stdout?.setEncoding('utf8').on('data', (d: string) => (this.stdout += d));
      proc.stderr?.setEncoding('utf8').on('data', (d: string) => {
        this.stderr += d;
        if (this.pronto.test(desta())) decidir(() => resolve('ok'));
      });
      proc.once('error', (erro) => decidir(() => reject(erro)));
      // 'close' (e nao 'exit'): o stderr ja foi todo lido quando ele dispara.
      proc.once('close', (codigo, sinal) => {
        decidir(() => {
          if (PORTA_EM_USO.test(desta())) resolve('em-uso');
          else reject(new Error(`${this.rotulo} saiu no boot (codigo=${String(codigo)} sinal=${String(sinal)}); stderr:\n${desta()}`));
        });
      });
    });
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
    await aguardar(async () => !(await aceitaConexao(this.porta)), 5000, () => `${this.rotulo}: porta ainda ocupada`);
  }
}

// ---------------------------------------------------------------------------
// Respostas cruas

export interface RespostaHttp {
  status: number;
  // Corpo JSON cru; os testes inspecionam campos dinamicamente.
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  bruto: string;
}

async function lerResposta(r: Response): Promise<RespostaHttp> {
  const bruto = await r.text();
  let body: RespostaHttp['body'];
  try {
    body = JSON.parse(bruto) as RespostaHttp['body'];
  } catch {
    body = { _bruto: bruto };
  }
  return { status: r.status, body, bruto };
}

export interface OpcoesMcp {
  capabilities?: Record<string, unknown>;
  traceparent?: string;
  id?: string | number;
}

let contador = 0;
const novoIdMsg = (): string => `msg-e2e-${Date.now().toString(36)}-${++contador}`;

// ---------------------------------------------------------------------------
// Sistema: MCP + agente

export interface OpcoesSistema {
  /** Sobe o agente ANTES do MCP (o MCP so sobe em `subirMcp()`). */
  agenteAntes?: boolean;
}

export class Sistema {
  /** Todos os corpos de resposta A2A recebidos (para checagem de vazamento). */
  readonly corposA2A: string[] = [];
  private constructor(
    readonly mcp: Processo,
    readonly agente: Processo,
  ) {}

  static async iniciar(opcoes: OpcoesSistema = {}): Promise<Sistema> {
    const portaMcp = await portaLivre();
    let portaAgente = await portaLivre();
    while (portaAgente === portaMcp) portaAgente = await portaLivre();
    // Segredo so em memoria; o mesmo valor vale para todo restart do MCP.
    const segredo = novoSegredo();
    const mcp = new Processo('servidor-mcp', MAIN_MCP, portaMcp, /^\[servidor-mcp\] ouvindo em /m, (porta) => ({
      MCP_PORT: String(porta),
      REQUEST_STATE_SECRET: segredo,
    }));
    // MCP_URL lido na hora do spawn: acompanha uma troca de porta do MCP no boot.
    const agente = new Processo('agente', MAIN_AGENTE, portaAgente, /^\[agente\] agente\.ouvindo /m, (porta) => ({
      AGENTE_PORT: String(porta),
      MCP_URL: `http://127.0.0.1:${mcp.porta}/mcp`,
      AGENTE_URL_PUBLICA: `http://127.0.0.1:${porta}/a2a`,
    }));
    const s = new Sistema(mcp, agente);
    try {
      if (opcoes.agenteAntes) {
        // O MCP_URL do agente ja aponta para portaMcp: o MCP nao pode trocar de porta depois.
        await agente.subir({ trocarPortaSeOcupada: true, evitar: () => [mcp.porta] });
      } else {
        await mcp.subir({ trocarPortaSeOcupada: true, evitar: () => [agente.porta] });
        await agente.subir({ trocarPortaSeOcupada: true, evitar: () => [mcp.porta] });
        await s.aguardarPronto();
      }
    } catch (erro) {
      await s.parar();
      throw erro;
    }
    return s;
  }

  get urlAgente(): string {
    return `http://127.0.0.1:${this.agente.porta}`;
  }

  get urlMcp(): string {
    return `http://127.0.0.1:${this.mcp.porta}/mcp`;
  }

  /** Card 200 e descoberta do boot concluida (log do agente + tools/list no stderr do MCP). */
  async aguardarPronto(prazoMs = 10_000): Promise<void> {
    await aguardar(
      async () => {
        try {
          const r = await fetch(`${this.urlAgente}/.well-known/agent-card.json`);
          await r.arrayBuffer();
          return r.status === 200;
        } catch {
          return false;
        }
      },
      prazoMs,
      () => `card do agente indisponivel; stderr:\n${this.agente.stderr}`,
    );
    await aguardar(
      () => this.agente.stderr.includes('mcp.descoberta.ok') && /method=tools\/list /.test(this.mcp.stderr),
      prazoMs,
      () => `descoberta MCP nao concluiu;\nagente:\n${this.agente.stderr}\nmcp:\n${this.mcp.stderr}`,
    );
  }

  /** Sem troca de porta: o MCP_URL do agente (ja no ar) fixou a porta do MCP. */
  subirMcp(): Promise<void> {
    return this.mcp.subir();
  }

  /** Mata o MCP e sobe outro na mesma porta com o MESMO segredo. */
  async reiniciarMcp(): Promise<void> {
    await this.mcp.parar();
    await this.mcp.subir();
  }

  async parar(): Promise<void> {
    await Promise.all([this.agente.parar(), this.mcp.parar()]);
  }

  /** Linhas `[mcp] ...` do stderr do servidor (todas as encarnacoes). */
  linhasMcp(): string[] {
    return this.mcp.stderr.split('\n').filter((l) => l.startsWith('[mcp] '));
  }

  // --- A2A -----------------------------------------------------------------

  async card(): Promise<RespostaHttp> {
    const r = await lerResposta(await fetch(`${this.urlAgente}/.well-known/agent-card.json`));
    this.corposA2A.push(r.bruto);
    return r;
  }

  /** POST /a2a com corpo cru (string) ou objeto. */
  async a2aCru(corpo: string | object, headers: Record<string, string> = {}): Promise<RespostaHttp> {
    const r = await fetch(`${this.urlAgente}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
    });
    const resp = await lerResposta(r);
    this.corposA2A.push(resp.bruto);
    return resp;
  }

  rpc(method: string, params: unknown, traceparent?: string): Promise<RespostaHttp> {
    return this.a2aCru(
      { jsonrpc: '2.0', id: ++contador, method, params },
      traceparent === undefined ? {} : { traceparent },
    );
  }

  enviar(texto: string, opcoes: { taskId?: string; traceparent?: string } = {}): Promise<RespostaHttp> {
    const message = {
      messageId: novoIdMsg(),
      role: 'ROLE_USER',
      parts: [{ text: texto }],
      ...(opcoes.taskId === undefined ? {} : { taskId: opcoes.taskId }),
    };
    return this.rpc('SendMessage', { message }, opcoes.traceparent);
  }

  obter(id: string): Promise<RespostaHttp> {
    return this.rpc('GetTask', { id });
  }

  // --- MCP direto ------------------------------------------------------------

  async mcpCru(metodo: string, params: Record<string, unknown>, opcoes: OpcoesMcp = {}): Promise<RespostaHttp> {
    const meta: Record<string, unknown> = {
      'io.modelcontextprotocol/protocolVersion': PROTOCOLO,
      'io.modelcontextprotocol/clientCapabilities': opcoes.capabilities ?? CAP_FORM,
    };
    if (opcoes.traceparent) meta.traceparent = opcoes.traceparent;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOLO,
      'Mcp-Method': metodo,
    };
    const nome = metodo === 'tools/call' ? params.name : metodo === 'resources/read' ? params.uri : undefined;
    if (typeof nome === 'string') headers['Mcp-Name'] = nome;
    const corpo = {
      jsonrpc: '2.0',
      id: opcoes.id ?? randomBytes(6).toString('hex'),
      method: metodo,
      params: { ...params, _meta: meta },
    };
    return lerResposta(await fetch(this.urlMcp, { method: 'POST', headers, body: JSON.stringify(corpo) }));
  }

  reservarMcp(args: Record<string, unknown>, opcoes: OpcoesMcp = {}): Promise<RespostaHttp> {
    return this.mcpCru('tools/call', { name: 'reservar_sala', arguments: args }, opcoes);
  }

  retomarMcp(
    args: Record<string, unknown>,
    chave: string,
    resposta: Record<string, unknown>,
    requestState: string,
    opcoes: OpcoesMcp = {},
  ): Promise<RespostaHttp> {
    return this.mcpCru(
      'tools/call',
      { name: 'reservar_sala', arguments: args, inputResponses: { [chave]: resposta }, requestState },
      opcoes,
    );
  }

  consultarMcp(sala: string, inicio: string, fim: string): Promise<RespostaHttp> {
    return this.mcpCru('tools/call', { name: 'consultar_disponibilidade', arguments: { sala, inicio, fim } });
  }
}

// ---------------------------------------------------------------------------
// Utilitarios de asserção

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return */
/** `result.task` de uma resposta A2A (lanca se veio erro). */
export function tarefa(r: RespostaHttp): any {
  const t = r.body.result?.task;
  if (t === undefined) throw new Error(`esperado result.task, veio: ${r.bruto}`);
  return t;
}

export function textoStatus(t: any): string {
  return ((t?.status?.message?.parts ?? []) as { text?: string }[]).map((p) => p.text ?? '').join('');
}

export function artefatoReserva(t: any): Record<string, unknown> {
  const a = ((t?.artifacts ?? []) as any[]).find((x) => x.name === 'reserva');
  if (a === undefined) throw new Error(`sem artifact reserva: ${JSON.stringify(t)}`);
  return JSON.parse((a.parts as { text: string }[]).map((p) => p.text).join(''));
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return */

/** Mesma adulteracao do validador: troca os 6 ultimos caracteres. */
export function adulterar(estado: string): string {
  return estado.slice(0, -6) + (estado.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA');
}
