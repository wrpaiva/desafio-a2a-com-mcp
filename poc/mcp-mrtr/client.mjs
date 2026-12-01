// Cliente com o SDK oficial @modelcontextprotocol/client v2, em modo MRTR manual:
// recebe o input_required CRU e faz o retry ele mesmo (id novo, inputResponses, requestState ecoado).
// Uso: node client.mjs [accept|decline]
import { randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const URL_MCP = new URL(process.env.MCP_URL ?? 'http://127.0.0.1:7301/mcp');
const acao = process.argv[2] ?? 'accept';
const traceId = randomBytes(16).toString('hex');
const tp = () => `00-${traceId}-${randomBytes(8).toString('hex')}-01`; // span muda, trace-id fica

// fetch instrumentado: mostra exatamente o que o SDK poe no fio
const fetchLog = async (url, init = {}) => {
  const h = new Headers(init.headers);
  const corpo = init.body ? JSON.parse(init.body) : undefined;
  const cab = ['mcp-protocol-version', 'mcp-method', 'mcp-name'].map((k) => `${k}=${h.get(k)}`).join(' ');
  console.log(`>>> ${init.method} ${cab}\n>>> body ${JSON.stringify(corpo)}`);
  const r = await fetch(url, init);
  console.log(`<<< HTTP ${r.status} ${r.headers.get('content-type')}`);
  return r;
};

const client = new Client(
  { name: 'poc-agente', version: '0.0.0' },
  {
    capabilities: { elicitation: { form: {} } },
    versionNegotiation: { mode: { pin: '2026-07-28' } },
    inputRequired: { autoFulfill: false }, // nunca auto-atender; o agente decide
  },
);
await client.connect(new StreamableHTTPClientTransport(URL_MCP, { fetch: fetchLog }));

const { tools } = await client.listTools(undefined, {});
console.log('tools:', tools.map((t) => t.name));

const params = {
  name: 'reservar_sala',
  arguments: { sala: 'sala-garagem', inicio: '2026-11-03T14:00:00-03:00', fim: '2026-11-03T15:00:00-03:00', responsavel: 'Marty' },
};
// client.callTool() valida outputSchema e rejeita o input_required (sem structuredContent) mesmo com
// allowInputRequired: true -- ver docs/POC-MCP.md. Por isso usamos client.request() tipado por metodo.
const chamar = (p) => client.request({ method: 'tools/call', params: p }, { allowInputRequired: true });
const r1 = await chamar({ ...params, _meta: { traceparent: tp() } });
console.log('resultado 1:', JSON.stringify(r1, null, 2));
if (r1.resultType !== 'input_required') throw new Error('esperava input_required');

const [chave] = Object.keys(r1.inputRequests);
const enumSalas = r1.inputRequests[chave].params.requestedSchema.properties.sala.enum;
const resposta = acao === 'accept' ? { action: 'accept', content: { sala: enumSalas[0] } } : { action: 'decline' };
const r2 = await chamar({ ...params, inputResponses: { [chave]: resposta }, requestState: r1.requestState, _meta: { traceparent: tp() } });
console.log('resultado 2:', JSON.stringify(r2, null, 2));
await client.close();
