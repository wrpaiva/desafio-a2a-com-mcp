// POC fase 00: MRTR (input_required) com o SDK oficial TypeScript v2, Streamable HTTP stateless.
// Uso: REQUEST_STATE_SECRET=<hex 32 bytes> node server.mjs
import { createServer } from 'node:http';
import {
  McpServer,
  createMcpHandler,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  ProtocolError,
  ProtocolErrorCode,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import * as z from 'zod';

const PORT = Number(process.env.MCP_PORT ?? 7301);
const PATH = '/mcp';
const CHAVE_INPUT = 'escolha_de_sala'; // chave de inputRequests escolhida pelo servidor

// ---- chave de integridade: so do ambiente, >= 32 bytes ----
const segredoHex = process.env.REQUEST_STATE_SECRET;
if (!segredoHex || !/^[0-9a-fA-F]{64,}$/.test(segredoHex)) {
  console.error('REQUEST_STATE_SECRET ausente ou invalido (esperado hex com >= 32 bytes)');
  process.exit(1);
}
const codec = createRequestStateCodec({
  key: Buffer.from(segredoHex, 'hex'), // Uint8Array de 32 bytes de entropia
  ttlSeconds: Number(process.env.REQUEST_STATE_TTL_SECONDS ?? 15 * 60), // 15 min; override so para teste de expiracao
  bind: (ctx) => ctx.mcpReq.method, // estado mintado em tools/call so vale em tools/call
});

// ---- dominio de brinquedo ----
const reservas = [];
let seq = 0;
const OCUPADA = 'sala-garagem'; // conflito fixo
const ALTERNATIVAS = ['sala-fusca', 'sala-mirante'];

function saida(dados) {
  return { content: [{ type: 'text', text: JSON.stringify(dados, null, 2) }], structuredContent: dados };
}
function reservar({ sala, inicio, fim, responsavel }) {
  seq += 1;
  const r = { reserva: `res-${String(seq).padStart(4, '0')}`, reservado: true, sala, inicio, fim, responsavel, politica: '2026-11-01', motivo: null };
  reservas.push(r);
  return saida(r);
}
const naoReservado = (motivo) =>
  saida({ reserva: null, reservado: false, sala: null, inicio: null, fim: null, responsavel: null, politica: null, motivo });

function pedirEscolha(requestState, alternativas) {
  return inputRequired({
    inputRequests: {
      [CHAVE_INPUT]: inputRequired.elicit({
        message: 'A sala pedida esta ocupada nesse intervalo. Escolha uma alternativa.',
        requestedSchema: {
          type: 'object',
          properties: {
            sala: { type: 'string', title: 'Sala', description: 'Sala alternativa escolhida', enum: alternativas },
          },
          required: ['sala'],
        },
      }),
    },
    requestState,
  });
}

const nullableStr = z.string().nullable();
const ReservaOut = z.object({
  reserva: nullableStr, reservado: z.boolean(), sala: nullableStr, inicio: nullableStr,
  fim: nullableStr, responsavel: nullableStr, politica: nullableStr, motivo: nullableStr,
});

// ---- fabrica: uma instancia nova por request HTTP (stateless) ----
function fabrica() {
  const server = new McpServer(
    { name: 'central-de-salas', version: '1.0.0' },
    {
      capabilities: { tools: {}, resources: {} },
      requestState: { verify: codec.verify }, // falha => -32602 "Invalid or expired requestState"
      inputRequired: { legacyShim: false }, // nada de elicitation push/sincrona
    },
  );

  // o motivo real da rejeicao do requestState ('mac'/'expired'/...) so chega aqui, nunca no fio
  server.server.onerror = (e) => console.error(`[server.onerror] ${e?.message ?? e}${e?.cause ? ` cause=${e.cause?.message ?? e.cause}` : ''}`);

  server.registerTool(
    'reservar_sala',
    {
      description: 'Reserva uma sala. Se o intervalo estiver ocupado, pergunta qual alternativa usar.',
      inputSchema: z.object({ sala: z.string(), inicio: z.string(), fim: z.string(), responsavel: z.string() }),
      outputSchema: ReservaOut,
    },
    async (args, ctx) => {
      const selado = ctx.mcpReq.requestState(); // payload ja verificado pelo hook, ou undefined
      if (selado !== undefined) {
        // RETRY: reconstroi do estado selado e ignora os argumentos reenviados
        if (selado.tool !== 'reservar_sala') throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'requestState de outra tool');
        const r = inputResponse(ctx.mcpReq.inputResponses, CHAVE_INPUT);
        if (r.kind === 'elicit' && (r.action === 'decline' || r.action === 'cancel')) return naoReservado(r.action === 'decline' ? 'recusado' : 'cancelado');
        const escolha = r.kind === 'elicit' && r.action === 'accept' ? r.content?.sala : undefined;
        if (typeof escolha !== 'string' || !selado.alternativas.includes(escolha)) {
          return pedirEscolha(await codec.mint(selado, ctx), selado.alternativas); // pergunta de novo
        }
        return reservar({ ...selado.args, sala: escolha });
      }
      if (args.sala === OCUPADA) {
        const estado = await codec.mint({ tool: 'reservar_sala', args, alternativas: ALTERNATIVAS }, ctx);
        return pedirEscolha(estado, ALTERNATIVAS);
      }
      return reservar(args);
    },
  );

  server.registerResource('politica', 'politica://uso', { mimeType: 'text/markdown' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'text/markdown', text: 'versao: 2026-11-01\n' }],
  }));
  return server;
}

const mcp = createMcpHandler(fabrica, {
  legacy: 'reject',
  responseMode: 'json',
  onerror: (e) => console.error(`[onerror] ${e?.message ?? e}`),
});
const paraNode = toNodeHandler(mcp);

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== PATH) { res.writeHead(404).end(); return; }
  let corpo;
  if (req.method === 'POST') {
    const partes = [];
    for await (const p of req) partes.push(p);
    try { corpo = JSON.parse(Buffer.concat(partes).toString('utf8')); } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    for (const m of Array.isArray(corpo) ? corpo : [corpo]) {
      console.error(`[mcp] method=${m?.method} id=${JSON.stringify(m?.id ?? null)} traceparent=${m?.params?._meta?.traceparent ?? '-'}`);
    }
  }
  await paraNode(req, res, corpo);
}).listen(PORT, '127.0.0.1', () => console.error(`[mcp] ouvindo em http://127.0.0.1:${PORT}${PATH} pid=${process.pid}`));
