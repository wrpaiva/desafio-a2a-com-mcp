// Sondas de wire cru (fetch puro), no mesmo formato do validador/validar.py.
// Uso: node raw.mjs <cenario> [arquivo-de-estado]
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const URL_MCP = process.env.MCP_URL ?? 'http://127.0.0.1:7301/mcp';
const PROTO = '2026-07-28';
const CAPS = { elicitation: { form: {} } };
const TRACEPARENT = `00-${randomBytes(16).toString('hex')}-${randomBytes(8).toString('hex')}-01`;
const ARGS = { sala: 'sala-garagem', inicio: '2026-11-03T14:00:00-03:00', fim: '2026-11-03T15:00:00-03:00', responsavel: 'Marty' };

async function mcp(metodo, params, { nome, caps = CAPS, omitir, hdr = {}, id = randomBytes(6).toString('hex') } = {}) {
  const meta = { 'io.modelcontextprotocol/protocolVersion': PROTO, 'io.modelcontextprotocol/clientCapabilities': caps, traceparent: TRACEPARENT };
  if (omitir) delete meta[`io.modelcontextprotocol/${omitir}`];
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTO, 'Mcp-Method': metodo, ...(nome ? { 'Mcp-Name': nome } : {}), ...hdr };
  const corpo = { jsonrpc: '2.0', id, method: metodo, params: { ...params, _meta: meta } };
  const r = await fetch(URL_MCP, { method: 'POST', headers, body: JSON.stringify(corpo) });
  const texto = await r.text();
  let json; try { json = JSON.parse(texto); } catch { json = { _bruto: texto }; }
  return { status: r.status, json };
}
const show = (rotulo, { status, json }) => console.log(`--- ${rotulo}\nHTTP ${status}\n${JSON.stringify(json, null, 2)}`);
const callReservar = (args = ARGS, extra = {}, opts = {}) => mcp('tools/call', { name: 'reservar_sala', arguments: args, ...extra }, { nome: 'reservar_sala', ...opts });

const cenarios = {
  async meta() {
    show('tools/list sem _meta protocolVersion', await mcp('tools/list', {}, { omitir: 'protocolVersion' }));
    show('tools/list sem _meta clientCapabilities', await mcp('tools/list', {}, { omitir: 'clientCapabilities' }));
  },
  async semElicitation() {
    show('conflito com clientCapabilities = {}', await callReservar(ARGS, {}, { caps: {} }));
    show('conflito com clientCapabilities = {elicitation:{}} (form implicito?)', await callReservar(ARGS, {}, { caps: { elicitation: {} } }));
  },
  async headers() {
    show('Mcp-Method divergente', await mcp('tools/list', {}, { hdr: { 'Mcp-Method': 'tools/call' } }));
    show('Mcp-Name divergente', await callReservar(ARGS, {}, { hdr: { 'Mcp-Name': 'listar_salas' } }));
    show('Mcp-Name ausente em tools/call', await mcp('tools/call', { name: 'reservar_sala', arguments: ARGS }));
    show('MCP-Protocol-Version divergente', await mcp('tools/list', {}, { hdr: { 'MCP-Protocol-Version': '2025-11-25' } }));
  },
  async adulterado() {
    const r1 = await callReservar();
    const estado = r1.json.result.requestState;
    const chave = Object.keys(r1.json.result.inputRequests)[0];
    const ruim = estado.slice(0, -6) + (estado.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA');
    show('retry com requestState adulterado', await callReservar(ARGS, { inputResponses: { [chave]: { action: 'accept', content: { sala: 'sala-fusca' } } }, requestState: ruim }));
  },
  async argsAdulterados() {
    const r1 = await callReservar();
    const { requestState, inputRequests } = r1.json.result;
    const chave = Object.keys(inputRequests)[0];
    show('retry com argumentos reenviados divergentes (Biff, 13h)', await callReservar({ sala: 'sala-mirante', inicio: '2026-11-03T13:00:00-03:00', fim: '2026-11-03T14:00:00-03:00', responsavel: 'Biff' }, { inputResponses: { [chave]: { action: 'accept', content: { sala: 'sala-fusca' } } }, requestState }));
  },
  async foraDoEnum() {
    const r1 = await callReservar();
    const { requestState, inputRequests } = r1.json.result;
    const chave = Object.keys(inputRequests)[0];
    show('retry com sala fora do enum (re-pergunta)', await callReservar(ARGS, { inputResponses: { [chave]: { action: 'accept', content: { sala: 'sala-delorean' } } }, requestState }));
  },
  async recusa() {
    const r1 = await callReservar();
    const { requestState, inputRequests } = r1.json.result;
    const chave = Object.keys(inputRequests)[0];
    show('retry decline', await callReservar(ARGS, { inputResponses: { [chave]: { action: 'decline' } }, requestState }));
  },
  async desconhecidos() {
    show('tools/call de tool inexistente', await mcp('tools/call', { name: 'voar_delorean', arguments: {} }, { nome: 'voar_delorean' }));
    show('resources/read de URI inexistente', await mcp('resources/read', { uri: 'politica://inexistente' }, { nome: 'politica://inexistente' }));
    show('resources/read de politica://uso', await mcp('resources/read', { uri: 'politica://uso' }, { nome: 'politica://uso' }));
  },
  async expirado() {
    const r1 = await callReservar();
    const { requestState, inputRequests } = r1.json.result;
    const chave = Object.keys(inputRequests)[0];
    await new Promise((ok) => setTimeout(ok, 3000));
    show('retry depois do TTL (servidor com REQUEST_STATE_TTL_SECONDS=2)', await callReservar(ARGS, { inputResponses: { [chave]: { action: 'accept', content: { sala: 'sala-fusca' } } }, requestState }));
  },
  async outroMetodo() {
    const r1 = await callReservar();
    const { requestState } = r1.json.result;
    show('requestState de tools/call reapresentado em resources/read', await mcp('resources/read', { uri: 'politica://uso', requestState }, { nome: 'politica://uso' }));
  },
  async toolsList() {
    show('tools/list', await mcp('tools/list', {}));
  },
  // restart: fase 1 guarda o input_required; fase 2 (outro processo de servidor) faz o retry
  async restart1(arquivo) {
    const r1 = await callReservar();
    show('input_required antes do restart', r1);
    writeFileSync(arquivo, JSON.stringify(r1.json.result));
  },
  async restart2(arquivo) {
    const { requestState, inputRequests } = JSON.parse(readFileSync(arquivo, 'utf8'));
    const chave = Object.keys(inputRequests)[0];
    show('retry depois do restart (mesmo segredo)', await callReservar(ARGS, { inputResponses: { [chave]: { action: 'accept', content: { sala: 'sala-mirante' } } }, requestState }));
  },
};

const [cenario, arg] = process.argv.slice(2);
console.log(`### cenario=${cenario} traceparent=${TRACEPARENT}`);
await cenarios[cenario](arg);
