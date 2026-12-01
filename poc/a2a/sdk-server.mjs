// POC A: servidor A2A usando o SDK oficial @a2a-js/sdk 1.3.0.
// Uso: PORT=7390 FIX_VERSION=1 node sdk-server.mjs
//   FIX_VERSION=1 injeta um contextBuilder que assume A2A-Version 1.0 quando o header falta.
import express from 'express';
import { randomUUID } from 'node:crypto';
import {
  AgentEvent,
  DefaultRequestHandler,
  InMemoryTaskStore,
  ServerCallContext,
  STATE_HEADERS_KEY,
  defaultServerCallContextBuilder,
} from '@a2a-js/sdk/server';
import { jsonRpcHandler, agentCardHandler, UserBuilder } from '@a2a-js/sdk/server/express';
import { TaskState, Role } from '@a2a-js/sdk';
import { agentCard } from './card.mjs';
import { chamarReservar, retomarReservar, parsePedido } from './fake-bridge.mjs';

const PORT = Number(process.env.PORT ?? 7390);
const BASE = `http://127.0.0.1:${PORT}`;

// Estado privado por Task: NUNCA entra no objeto Task do SDK (nem em metadata).
const pendentes = new Map(); // taskId -> {pedido, chave, requestState, alternativas}

const textPart = (t) => ({ content: { $case: 'text', value: t }, filename: '', mediaType: '' });
const agentMsg = (taskId, contextId, t) => ({
  messageId: `msg-${randomUUID().slice(0, 12)}`,
  role: Role.ROLE_AGENT,
  parts: [textPart(t)],
  taskId,
  contextId,
  extensions: [],
  referenceTaskIds: [],
});
const textoDe = (msg) => (msg.parts ?? []).filter((p) => p.content?.$case === 'text').map((p) => p.content.value).join(' ');

class ReservaExecutor {
  async execute(ctx, bus) {
    const { taskId, contextId } = ctx;
    const headers = ctx.context.state.get(STATE_HEADERS_KEY) ?? {};
    const traceparent = headers['traceparent'];
    const status = (state, texto) => bus.publish(AgentEvent.statusUpdate({
      taskId, contextId, status: { state, message: texto === undefined ? undefined : agentMsg(taskId, contextId, texto) }, metadata: undefined,
    }));
    const entrada = parsePedido(textoDe(ctx.userMessage));

    if (!ctx.task) {
      // Task nova. history vazio: o ResultManager insere a mensagem do usuario crua (sem taskId/contextId).
      bus.publish(AgentEvent.task({ id: taskId, contextId, status: { state: TaskState.TASK_STATE_SUBMITTED }, history: [], artifacts: [] }));
      status(TaskState.TASK_STATE_WORKING);
      if (entrada.tipo !== 'reservar') return status(TaskState.TASK_STATE_FAILED, 'Pedido invalido');
      return this.aplicar(chamarReservar(entrada.pedido, traceparent), { taskId, contextId, bus, status, pedido: entrada.pedido });
    }

    // Continuacao (o SDK ja recusou Task terminal antes de chegar aqui).
    bus.publish(AgentEvent.task(ctx.task));
    const pendente = pendentes.get(taskId);
    if (!pendente) return status(TaskState.TASK_STATE_FAILED, 'Task sem estado pendente');
    const lista = `alternativas: ${pendente.alternativas.join(', ')}`;
    if (entrada.tipo !== 'escolha') return status(TaskState.TASK_STATE_INPUT_REQUIRED, lista);
    let resposta;
    if (entrada.valor === 'recusar') resposta = { action: 'decline' };
    else if (pendente.alternativas.includes(entrada.valor)) resposta = { action: 'accept', content: { sala: entrada.valor } };
    else return status(TaskState.TASK_STATE_INPUT_REQUIRED, lista);
    status(TaskState.TASK_STATE_WORKING);
    pendentes.delete(taskId);
    return this.aplicar(retomarReservar(pendente, resposta, traceparent), { taskId, contextId, bus, status, pedido: pendente.pedido });
  }

  aplicar(r, { taskId, contextId, bus, status, pedido }) {
    switch (r.tipo) {
      case 'input_required':
        pendentes.set(taskId, { pedido, chave: r.chave, requestState: r.requestState, alternativas: r.alternativas });
        return status(TaskState.TASK_STATE_INPUT_REQUIRED, `alternativas: ${r.alternativas.join(', ')}`);
      case 'ok':
        bus.publish(AgentEvent.artifactUpdate({
          taskId, contextId, append: false, lastChunk: true, metadata: undefined,
          artifact: { artifactId: `art-${randomUUID().slice(0, 12)}`, name: 'reserva', description: '', parts: [textPart(JSON.stringify(r.reserva))], extensions: [] },
        }));
        return status(TaskState.TASK_STATE_COMPLETED, `Reserva ${r.reserva.reserva} confirmada na ${r.reserva.sala}.`);
      case 'recusado':
        return status(TaskState.TASK_STATE_CANCELED, r.motivo);
      default:
        return status(TaskState.TASK_STATE_FAILED, r.mensagem);
    }
  }

  async cancelTask() {}
}

const card = agentCard(BASE);
const handler = new DefaultRequestHandler(card, new InMemoryTaskStore(), new ReservaExecutor());

// Sem A2A-Version o SDK assume 0.3 (ABSENT_HEADER_VERSION). O validador nao manda o header.
const contextBuilder = process.env.FIX_VERSION === '1'
  ? (opts) => defaultServerCallContextBuilder({ ...opts, requestedVersion: opts.requestedVersion ?? '1.0' })
  : undefined;

const app = express();
app.use('/.well-known/agent-card.json', agentCardHandler({ agentCardProvider: handler }));
app.use('/a2a', jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication, contextBuilder }));
app.listen(PORT, '127.0.0.1', () => console.error(`[sdk-server] ${BASE} FIX_VERSION=${process.env.FIX_VERSION ?? '0'}`));
void ServerCallContext;
