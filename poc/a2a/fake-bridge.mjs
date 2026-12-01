// Ponte FALSA usada pelas duas POCs (SDK e manual). Simula o que o servidor MCP
// responderia, sem MCP de verdade: o objetivo aqui e so exercitar o lado A2A.
// Devolve um "resultado de tool" no formato que a ponte real vai produzir.

export const SEGREDO_FAKE = 'rs-SEGREDO-NAO-PODE-VAZAR-0123456789abcdef0123456789';

const reservas = [];
let seq = 0;

function reservar(sala, inicio, fim, responsavel) {
  seq += 1;
  const r = { reserva: `res-${String(seq).padStart(4, '0')}`, sala, inicio, fim, responsavel, politica: '2026-11-01' };
  reservas.push(r);
  return r;
}

// pedido: {sala, inicio, fim, responsavel}
export function chamarReservar(pedido, traceparent) {
  console.error(`[fake-mcp] tools/call reservar_sala traceparent=${traceparent ?? '-'} args=${JSON.stringify(pedido)}`);
  if (pedido.sala === 'sala-delorean') {
    return { tipo: 'erro', mensagem: 'Sala inexistente: sala-delorean' };
  }
  if (pedido.sala === 'sala-garagem') {
    return {
      tipo: 'input_required',
      chave: 'escolha_sala',
      alternativas: ['sala-fusca', 'sala-mirante'],
      requestState: SEGREDO_FAKE,
    };
  }
  return { tipo: 'ok', reserva: reservar(pedido.sala, pedido.inicio, pedido.fim, pedido.responsavel) };
}

// retry: mesmo pedido + inputResponses + requestState ecoado
export function retomarReservar(pendente, resposta, traceparent) {
  console.error(`[fake-mcp] tools/call (retry) traceparent=${traceparent ?? '-'} key=${pendente.chave} resposta=${JSON.stringify(resposta)} requestStateEcoado=${pendente.requestState === SEGREDO_FAKE}`);
  if (resposta.action === 'decline') {
    return { tipo: 'recusado', motivo: 'Usuario recusou as alternativas' };
  }
  const p = pendente.pedido;
  return { tipo: 'ok', reserva: reservar(resposta.content.sala, p.inicio, p.fim, p.responsavel) };
}

export function parsePedido(texto) {
  const t = texto.trim();
  if (t.startsWith('reservar ')) {
    const kv = Object.fromEntries(t.slice(9).trim().split(/\s+/).map((s) => {
      const i = s.indexOf('=');
      return [s.slice(0, i), s.slice(i + 1)];
    }));
    return { tipo: 'reservar', pedido: { sala: kv.sala, inicio: kv.inicio, fim: kv.fim, responsavel: kv.responsavel } };
  }
  const m = /^escolha=(\S+)$/.exec(t);
  if (m) return { tipo: 'escolha', valor: m[1] };
  return { tipo: 'invalido' };
}
