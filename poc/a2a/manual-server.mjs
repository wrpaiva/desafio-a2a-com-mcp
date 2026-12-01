// POC B: servidor A2A v1.0 (binding JSON-RPC) escrito a mao, so com node:http.
// Uso: PORT=7391 node manual-server.mjs
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { agentCard } from './card.mjs';
import { chamarReservar, retomarReservar, parsePedido } from './fake-bridge.mjs';

const PORT = Number(process.env.PORT ?? 7391);
const BASE = `http://127.0.0.1:${PORT}`;
const novoId = (p) => `${p}-${randomBytes(6).toString('hex')}`;

const TERMINAIS = new Set(['TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED', 'TASK_STATE_REJECTED']);
// Erros JSON-RPC (codigos da secao de erros da spec A2A v1.0 / JSON-RPC 2.0)
const ERR = {
  PARSE: [-32700, 'Parse error'],
  INVALID_REQUEST: [-32600, 'Invalid Request'],
  METHOD_NOT_FOUND: [-32601, 'Method not found'],
  INVALID_PARAMS: [-32602, 'Invalid params'],
  TASK_NOT_FOUND: [-32001, 'Task not found'],
  UNSUPPORTED: [-32004, 'This operation is not supported'],
};
class RpcError extends Error {
  constructor([code, message], detail) { super(detail ?? message); this.code = code; }
}

// --- Task store: DTO publico e estado privado em mapas SEPARADOS ---
const tasks = new Map();     // taskId -> Task publica (forma exata do wire)
const pendentes = new Map(); // taskId -> {pedido, chave, requestState, alternativas} (nunca serializado)

const msgAgente = (task, texto) => ({
  messageId: novoId('msg'), role: 'ROLE_AGENT', parts: [{ text: texto }], taskId: task.id, contextId: task.contextId,
});
function transitar(task, state, texto) {
  if (TERMINAIS.has(task.status.state)) throw new Error(`transicao proibida a partir de ${task.status.state}`);
  task.status = { state };
  if (texto !== undefined) {
    const m = msgAgente(task, texto);
    task.status.message = m;
    task.history.push(m);
  }
}
function aplicar(task, r, pedido) {
  switch (r.tipo) {
    case 'input_required':
      pendentes.set(task.id, { pedido, chave: r.chave, requestState: r.requestState, alternativas: r.alternativas });
      return transitar(task, 'TASK_STATE_INPUT_REQUIRED', `alternativas: ${r.alternativas.join(', ')}`);
    case 'ok':
      task.artifacts.push({ artifactId: novoId('art'), name: 'reserva', parts: [{ text: JSON.stringify(r.reserva) }] });
      return transitar(task, 'TASK_STATE_COMPLETED', `Reserva ${r.reserva.reserva} confirmada na ${r.reserva.sala}.`);
    case 'recusado':
      return transitar(task, 'TASK_STATE_CANCELED', r.motivo);
    default:
      return transitar(task, 'TASK_STATE_FAILED', r.mensagem);
  }
}

// --- metodos ---
async function sendMessage(params, ctx) {
  const msg = params?.message;
  if (!msg || typeof msg.messageId !== 'string' || !Array.isArray(msg.parts)) throw new RpcError(ERR.INVALID_PARAMS, 'message.messageId e message.parts sao obrigatorios');
  const texto = msg.parts.map((p) => p.text ?? '').join(' ');
  const entrada = parsePedido(texto);

  if (!msg.taskId) {
    const task = { id: novoId('task'), contextId: msg.contextId ?? novoId('ctx'), status: { state: 'TASK_STATE_SUBMITTED' }, history: [msg], artifacts: [] };
    tasks.set(task.id, task);
    transitar(task, 'TASK_STATE_WORKING');
    if (entrada.tipo !== 'reservar') { transitar(task, 'TASK_STATE_FAILED', 'Pedido invalido'); return { task }; }
    aplicar(task, await chamarReservar(entrada.pedido, ctx.traceparent), entrada.pedido);
    return { task };
  }

  const task = tasks.get(msg.taskId);
  if (!task) throw new RpcError(ERR.TASK_NOT_FOUND, `Task not found: ${msg.taskId}`);
  if (TERMINAIS.has(task.status.state)) throw new RpcError(ERR.UNSUPPORTED, `Task ${task.id} is in terminal state ${task.status.state}`);
  if (task.status.state !== 'TASK_STATE_INPUT_REQUIRED') throw new RpcError(ERR.UNSUPPORTED, `Task ${task.id} is not awaiting input`);
  task.history.push(msg);
  const pendente = pendentes.get(task.id);
  const lista = `alternativas: ${pendente.alternativas.join(', ')}`;
  let resposta;
  if (entrada.tipo === 'escolha' && entrada.valor === 'recusar') resposta = { action: 'decline' };
  else if (entrada.tipo === 'escolha' && pendente.alternativas.includes(entrada.valor)) resposta = { action: 'accept', content: { sala: entrada.valor } };
  else { transitar(task, 'TASK_STATE_INPUT_REQUIRED', lista); return { task }; }
  pendentes.delete(task.id); // reivindica de forma sincrona: dois retries concorrentes nao reusam o requestState
  transitar(task, 'TASK_STATE_WORKING');
  aplicar(task, await retomarReservar(pendente, resposta, ctx.traceparent), pendente.pedido);
  return { task };
}
function getTask(params) {
  const task = tasks.get(params?.id);
  if (!task) throw new RpcError(ERR.TASK_NOT_FOUND, `Task not found: ${params?.id}`);
  return { task };
}
const METODOS = { SendMessage: sendMessage, GetTask: getTask };

// --- JSON-RPC 2.0 ---
async function despachar(bruto, ctx) {
  let req;
  try { req = JSON.parse(bruto); } catch { return { jsonrpc: '2.0', id: null, error: { code: ERR.PARSE[0], message: ERR.PARSE[1] } }; }
  const id = req?.id ?? null;
  try {
    if (req?.jsonrpc !== '2.0' || typeof req.method !== 'string') throw new RpcError(ERR.INVALID_REQUEST);
    const fn = METODOS[req.method];
    if (!fn) throw new RpcError(ERR.METHOD_NOT_FOUND, `Method not found: ${req.method}`);
    // structuredClone: a resposta e um snapshot; mutacoes futuras da Task nao afetam o que ja foi serializado
    return { jsonrpc: '2.0', id, result: structuredClone(await fn(req.params, ctx)) };
  } catch (e) {
    const code = e instanceof RpcError ? e.code : -32603;
    return { jsonrpc: '2.0', id, error: { code, message: e instanceof RpcError ? e.message : 'Internal error' } };
  }
}

const card = agentCard(BASE);
http.createServer(async (req, res) => {
  const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.method === 'GET' && req.url === '/.well-known/agent-card.json') return json(200, card);
  if (req.method === 'POST' && req.url === '/a2a') {
    let bruto = '';
    for await (const c of req) bruto += c;
    return json(200, await despachar(bruto, { traceparent: req.headers['traceparent'] }));
  }
  json(404, { error: 'not found' });
}).listen(PORT, '127.0.0.1', () => console.error(`[manual-server] ${BASE}`));
