/**
 * Transporte A2A v1.0, binding JSON-RPC 2.0, escrito a mao sobre `node:http`
 * (sem @a2a-js/sdk: ele trata request sem header `A2A-Version` como v0.3, e o
 * validador nunca manda esse header; ver README, "Limitacoes dos SDKs").
 *
 * - `GET /.well-known/agent-card.json` -> 200 com o Agent Card.
 * - `POST /a2a` -> JSON-RPC: `SendMessage` e `GetTask`, sincronos, resposta em
 *   `result.task` (wires 08-10). Erros JSON-RPC saem com HTTP 200. Notificacao (sem
 *   membro `id`) e processada e recebe 204 sem corpo.
 * - Qualquer outro caminho -> 404.
 *
 * Esta camada so valida a forma dos params e traduz erros. Regras de Task ficam no
 * nucleo (`ServicoAgente`). Erro inesperado vira -32603 com mensagem generica: nada
 * de detalhe interno (nem requestState) na resposta.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { logAgente, type FuncaoLog } from '../observability/traceparent.js';
import {
  CODIGOS_A2A,
  ErroA2A,
  type ParamsEnviarMensagem,
  type ServicoAgente,
  type Tarefa,
} from '../task/contrato.js';
import type { AgentCard } from './card.js';

export const CAMINHO_CARD = '/.well-known/agent-card.json';
export const CAMINHO_A2A = '/a2a';
/** Limite do corpo de um request JSON-RPC (64 KiB; os pedidos do protocolo tem < 1 KiB). */
export const LIMITE_CORPO_PADRAO = 64 * 1024;
/**
 * Limites de memoria por mensagem (tudo isso fica guardado na Task, no history):
 * numero de partes, soma dos textos das partes e tamanho de cada id. Os comandos do protocolo tem bem
 * menos que isso (`responsavel` vai ate 200 no servidor MCP). Acima -> -32602 e nada
 * e guardado; sem eles, mensagens grandes repetidas esgotavam o heap do agente.
 */
export const LIMITE_TEXTO_MENSAGEM = 2048;
export const LIMITE_PARTES = 16;
export const LIMITE_ID = 128;

export interface OpcoesServidorA2A {
  readonly servico: ServicoAgente;
  readonly card: AgentCard;
  /** Logger de uma linha. Padrao: `logAgente` (stderr). */
  readonly log?: FuncaoLog;
  /** Tamanho maximo do corpo em bytes. Padrao: LIMITE_CORPO_PADRAO. */
  readonly limiteCorpoBytes?: number;
}

type IdJsonRpc = string | number | null;

interface RespostaJsonRpc {
  readonly jsonrpc: '2.0';
  readonly id: IdJsonRpc;
  readonly result?: { readonly task: Tarefa };
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

const MENSAGENS_PADRAO = {
  parseError: 'Parse error',
  invalidRequest: 'Invalid Request',
  methodNotFound: 'Method not found',
  invalidParams: 'Invalid params',
  internalError: 'Internal error',
} as const;

class CorpoGrandeDemais extends Error {}

function ehObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function ehStringNaoVazia(valor: unknown): valor is string {
  return typeof valor === 'string' && valor !== '';
}

function ehIdValido(valor: unknown): valor is IdJsonRpc {
  return valor === null || typeof valor === 'string' || (typeof valor === 'number' && Number.isFinite(valor));
}

function erroParams(detalhe: string): ErroA2A {
  return new ErroA2A(`${MENSAGENS_PADRAO.invalidParams}: ${detalhe}`, CODIGOS_A2A.invalidParams);
}

/** Validacao estrutural de SendMessage. Devolve params limpos (so os campos do contrato). */
export function validarParamsEnviarMensagem(params: unknown): ParamsEnviarMensagem {
  if (!ehObjeto(params)) throw erroParams('params deve ser um objeto');
  const m = params['message'];
  if (!ehObjeto(m)) throw erroParams('message deve ser um objeto');
  if (!ehStringNaoVazia(m['messageId'])) throw erroParams('message.messageId deve ser string');
  if (m['role'] !== 'ROLE_USER') throw erroParams('message.role deve ser ROLE_USER');
  const parts: unknown = m['parts'];
  if (!Array.isArray(parts)) throw erroParams('message.parts deve ser uma lista');
  if (parts.length > LIMITE_PARTES) throw erroParams(`message.parts acima de ${LIMITE_PARTES} partes`);
  const taskId = m['taskId'];
  const contextId = m['contextId'];
  if (taskId !== undefined && !ehStringNaoVazia(taskId)) throw erroParams('message.taskId deve ser string');
  if (contextId !== undefined && !ehStringNaoVazia(contextId)) {
    throw erroParams('message.contextId deve ser string');
  }
  for (const [campo, valor] of [['messageId', m['messageId']], ['taskId', taskId], ['contextId', contextId]] as const) {
    if (typeof valor === 'string' && valor.length > LIMITE_ID) {
      throw erroParams(`message.${campo} acima de ${LIMITE_ID} caracteres`);
    }
  }
  let texto = 0;
  for (const p of parts as unknown[]) {
    if (ehObjeto(p) && typeof p['text'] === 'string') texto += p['text'].length;
  }
  if (texto > LIMITE_TEXTO_MENSAGEM) {
    throw erroParams(`texto da mensagem acima de ${LIMITE_TEXTO_MENSAGEM} caracteres`);
  }
  return {
    message: {
      messageId: m['messageId'],
      role: 'ROLE_USER',
      parts: parts as readonly unknown[],
      ...(taskId === undefined ? {} : { taskId }),
      ...(contextId === undefined ? {} : { contextId }),
    },
  };
}

export function validarParamsObterTarefa(params: unknown): string {
  if (!ehObjeto(params)) throw erroParams('params deve ser um objeto');
  const id = params['id'];
  if (!ehStringNaoVazia(id)) throw erroParams('id deve ser string');
  return id;
}

function headerTraceparent(req: IncomingMessage): string | undefined {
  const valor = req.headers['traceparent'];
  return Array.isArray(valor) ? valor[0] : valor;
}

async function lerCorpo(req: IncomingMessage, limite: number): Promise<string> {
  const declarado = Number(req.headers['content-length']);
  if (Number.isFinite(declarado) && declarado > limite) throw new CorpoGrandeDemais();
  const pedacos: Buffer[] = [];
  let total = 0;
  for await (const pedaco of req as AsyncIterable<Buffer>) {
    total += pedaco.length;
    if (total > limite) throw new CorpoGrandeDemais();
    pedacos.push(pedaco);
  }
  return Buffer.concat(pedacos).toString('utf8');
}

function enviarJson(res: ServerResponse, status: number, corpo: unknown, extras: Record<string, string> = {}): void {
  const texto = JSON.stringify(corpo);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(texto),
    ...extras,
  });
  res.end(texto);
}

function erroJsonRpc(id: IdJsonRpc, code: number, message: string, data?: unknown): RespostaJsonRpc {
  return { jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } };
}

export function criarServidorA2A(opcoes: OpcoesServidorA2A): Server {
  const { servico, card } = opcoes;
  const log: FuncaoLog = opcoes.log ?? ((evento, campos) => logAgente(evento, campos));
  const limite = opcoes.limiteCorpoBytes ?? LIMITE_CORPO_PADRAO;

  /**
   * Devolve a resposta JSON-RPC, ou `undefined` para uma notificacao (request valido SEM o
   * membro `id`): o JSON-RPC 2.0 proibe responder notificacao, mesmo com erro. Ela e
   * processada normalmente e a camada HTTP responde 204 sem corpo. Request invalido ou JSON
   * quebrado continua recebendo -32600/-32700 com id null (o id nao pode ser determinado).
   * O validador sempre manda `id`, entao isso nao muda nada para ele.
   */
  async function despachar(bruto: string, traceparent: string | undefined): Promise<RespostaJsonRpc | undefined> {
    let req: unknown;
    try {
      req = JSON.parse(bruto);
    } catch {
      log('a2a.request', { erro: CODIGOS_A2A.parseError, traceparent });
      return erroJsonRpc(null, CODIGOS_A2A.parseError, MENSAGENS_PADRAO.parseError);
    }

    const idBruto = ehObjeto(req) ? req['id'] : undefined;
    const id: IdJsonRpc = ehIdValido(idBruto) ? idBruto : null;
    const metodo = ehObjeto(req) && typeof req['method'] === 'string' ? req['method'] : undefined;
    let taskId: string | undefined;
    let estado: string | undefined;
    let notificacao = false;

    try {
      if (
        !ehObjeto(req) ||
        req['jsonrpc'] !== '2.0' ||
        metodo === undefined ||
        (idBruto !== undefined && !ehIdValido(idBruto))
      ) {
        throw new ErroA2A(MENSAGENS_PADRAO.invalidRequest, CODIGOS_A2A.invalidRequest);
      }
      notificacao = !('id' in req);
      let tarefa: Tarefa;
      switch (metodo) {
        case 'SendMessage': {
          const params = validarParamsEnviarMensagem(req['params']);
          taskId = params.message.taskId;
          tarefa = await servico.enviarMensagem(params, traceparent === undefined ? {} : { traceparent });
          break;
        }
        case 'GetTask': {
          taskId = validarParamsObterTarefa(req['params']);
          tarefa = servico.obterTarefa(taskId);
          break;
        }
        default:
          throw new ErroA2A(`${MENSAGENS_PADRAO.methodNotFound}: ${metodo}`, CODIGOS_A2A.methodNotFound);
      }
      taskId = tarefa.id;
      estado = tarefa.status.state;
      log('a2a.request', { method: metodo, id: id ?? undefined, taskId, estado, traceparent, notificacao: notificacao ? 'sim' : undefined });
      return notificacao ? undefined : { jsonrpc: '2.0', id, result: { task: tarefa } };
    } catch (erro) {
      if (erro instanceof ErroA2A) {
        log('a2a.request', { method: metodo, id: id ?? undefined, taskId, erro: erro.codigo, traceparent });
        return notificacao ? undefined : erroJsonRpc(id, erro.codigo, erro.message, erro.data);
      }
      // Detalhe so no log local (nome da classe); a resposta e generica.
      const nome = erro instanceof Error ? erro.name : typeof erro;
      log('a2a.request', { method: metodo, id: id ?? undefined, taskId, erro: CODIGOS_A2A.internalError, causa: nome, traceparent });
      return notificacao ? undefined : erroJsonRpc(id, CODIGOS_A2A.internalError, MENSAGENS_PADRAO.internalError);
    }
  }

  async function tratar(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const caminho = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (caminho === CAMINHO_CARD) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        enviarJson(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' });
        return;
      }
      enviarJson(res, 200, card);
      return;
    }

    if (caminho === CAMINHO_A2A) {
      if (req.method !== 'POST') {
        enviarJson(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
        return;
      }
      let bruto: string;
      try {
        bruto = await lerCorpo(req, limite);
      } catch (erro) {
        if (erro instanceof CorpoGrandeDemais) {
          log('a2a.request', { erro: CODIGOS_A2A.invalidRequest, causa: 'corpo acima do limite' });
          enviarJson(
            res,
            413,
            erroJsonRpc(null, CODIGOS_A2A.invalidRequest, `${MENSAGENS_PADRAO.invalidRequest}: corpo acima do limite`),
            { connection: 'close' },
          );
          req.resume();
          return;
        }
        throw erro;
      }
      const resposta = await despachar(bruto, headerTraceparent(req));
      if (resposta === undefined) {
        res.writeHead(204).end(); // notificacao: sem corpo
      } else {
        enviarJson(res, 200, resposta);
      }
      return;
    }

    enviarJson(res, 404, { error: 'not found' });
  }

  return createServer((req, res) => {
    tratar(req, res).catch(() => {
      if (!res.headersSent) {
        enviarJson(res, 500, erroJsonRpc(null, CODIGOS_A2A.internalError, MENSAGENS_PADRAO.internalError));
      } else {
        res.destroy();
      }
    });
  });
}
