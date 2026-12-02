/**
 * Maleabilidade do requestState (wire `v1.<corpo b64url>.<mac b64url>`): o MAC de 32 bytes
 * vira 43 caracteres base64url e os 2 bits baixos do ultimo caractere sobram. O decoder do
 * SDK (atob) os ignora, entao trocar so o ultimo caractere por outro do mesmo grupo de 4
 * passaria. O wrapper exige base64url canonico em cada segmento antes de delegar ao SDK.
 */
import { randomBytes } from 'node:crypto';
import type { ServerContext } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { criarCodecRequestState } from '../src/protocol/request-state.js';

const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const ctx = { mcpReq: { method: 'tools/call' } } as unknown as ServerContext;
// Antes da correcao, os 3 vizinhos do mesmo grupo passavam sempre: poucos estados bastam.
const N_ESTADOS = 40;
const TETO_MS = 30_000;

function trocar(estado: string, i: number, c: string): string {
  return estado.slice(0, i) + c + estado.slice(i + 1);
}

async function recusado(verificar: () => Promise<unknown>): Promise<boolean> {
  try {
    await verificar();
    return false;
  } catch {
    return true;
  }
}

describe('requestState: so a codificacao canonica e aceita', () => {
  it(`${N_ESTADOS} estados: toda troca do ultimo caractere e recusada; o original verifica`, async () => {
    const codec = criarCodecRequestState<{ n: number }>(new Uint8Array(randomBytes(32)));
    const aceitos: string[] = [];
    for (let n = 0; n < N_ESTADOS; n++) {
      const estado = await codec.mint({ n }, ctx);
      expect(estado.split('.')).toHaveLength(3);
      expect(estado.startsWith('v1.')).toBe(true);
      expect(await codec.verify(estado, ctx)).toEqual({ n });
      const ultimo = estado.length - 1;
      for (const c of ALFABETO) {
        if (c === estado[ultimo]) continue;
        const adulterado = trocar(estado, ultimo, c);
        if (!(await recusado(() => codec.verify(adulterado, ctx)))) aceitos.push(adulterado);
      }
    }
    expect(aceitos).toEqual([]);
  }, TETO_MS);

  it('troca de um caractere em qualquer posicao (amostra de estados) e recusada', async () => {
    const codec = criarCodecRequestState<{ sala: string; n: number }>(new Uint8Array(randomBytes(32)));
    const aceitos: string[] = [];
    for (let n = 0; n < 10; n++) {
      const estado = await codec.mint({ sala: 'sala-fusca', n }, ctx);
      for (let i = 0; i < estado.length; i++) {
        // posicoes do meio: amostra de alternativas; fim de segmento: todas
        const fimDeSegmento = i === estado.length - 1 || estado[i + 1] === '.';
        const alternativas = fimDeSegmento ? [...ALFABETO, '.'] : [ALFABETO[(i * 7 + n) % 64]!, '.', '='];
        for (const c of alternativas) {
          if (c === estado[i]) continue;
          const adulterado = trocar(estado, i, c);
          if (!(await recusado(() => codec.verify(adulterado, ctx)))) aceitos.push(`${i}:${adulterado}`);
        }
      }
      expect(await codec.verify(estado, ctx)).toEqual({ sala: 'sala-fusca', n });
    }
    expect(aceitos).toEqual([]);
  }, TETO_MS);

  it('caracteres fora do alfabeto base64url (+ / = espaco) no MAC sao recusados', async () => {
    const codec = criarCodecRequestState(new Uint8Array(randomBytes(32)));
    const estado = await codec.mint({ ok: true }, ctx);
    const corpoMac = estado.lastIndexOf('.');
    const mac = estado.slice(corpoMac + 1);
    const padrao = mac.replaceAll('-', '+').replaceAll('_', '/');
    const variantes = [`${estado}=`, `${estado} `, ` ${estado}`, `${estado.slice(0, corpoMac + 1)}${padrao}`, `${estado.slice(0, corpoMac + 1)} ${mac}`];
    for (const v of variantes) {
      if (v === estado) continue;
      expect(await recusado(() => codec.verify(v, ctx)), JSON.stringify(v)).toBe(true);
    }
    expect(await codec.verify(estado, ctx)).toEqual({ ok: true });
  });
});
