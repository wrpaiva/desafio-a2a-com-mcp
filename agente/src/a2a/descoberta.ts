/**
 * Descoberta MCP no boot do agente.
 *
 * Na primeira conexao o SDK MCP manda um probe `server/discover` sem traceparent. Se isso
 * acontecesse dentro da primeira Task, o log do servidor MCP teria um request daquela Task
 * sem trace-id. Por isso o agente conecta e faz `tools/list` uma vez no boot, sem
 * traceparent, antes de atender Task. Se o MCP ainda nao estiver de pe, tenta de novo com
 * backoff exponencial (sem derrubar o processo) ate conseguir ou ate o sinal abortar.
 */
import { setTimeout as dormir } from 'node:timers/promises';
import type { ClienteMcp } from '../mcp/contrato.js';
import type { ServicoAgente } from '../task/contrato.js';
import type { FuncaoLog } from './servidor.js';

export interface OpcoesDescoberta {
  readonly clienteMcp: ClienteMcp;
  readonly log: FuncaoLog;
  /** Interrompe as novas tentativas (ex.: SIGTERM). */
  readonly sinal?: AbortSignal;
  readonly atrasoInicialMs?: number;
  readonly atrasoMaximoMs?: number;
}

export interface DescobertaMcp {
  /** Resolve `true` quando a descoberta deu certo; `false` se foi abortada antes. */
  readonly concluida: Promise<boolean>;
  /** Espera so a tentativa em andamento (nunca rejeita; nao espera o backoff). */
  aguardarTentativa(): Promise<void>;
}

export function iniciarDescobertaMcp(opcoes: OpcoesDescoberta): DescobertaMcp {
  const { clienteMcp, log, sinal } = opcoes;
  const atrasoMaximo = opcoes.atrasoMaximoMs ?? 5000;
  let atraso = opcoes.atrasoInicialMs ?? 250;
  let tentativaAtual: Promise<boolean> = Promise.resolve(false);
  let pronto = false;

  async function laco(): Promise<boolean> {
    for (let n = 1; sinal?.aborted !== true; n++) {
      tentativaAtual = clienteMcp.descobrirTools().then(
        (tools) => {
          log('mcp.descoberta.ok', { tentativa: n, tools: tools.join(',') });
          return true;
        },
        (erro: unknown) => {
          const motivo = erro instanceof Error ? erro.message : String(erro);
          log('mcp.descoberta.falha', { tentativa: n, proximaEmMs: atraso, motivo });
          return false;
        },
      );
      if (await tentativaAtual) {
        pronto = true;
        return true;
      }
      try {
        await dormir(atraso, undefined, sinal === undefined ? {} : { signal: sinal });
      } catch {
        break; // abortado
      }
      atraso = Math.min(atraso * 2, atrasoMaximo);
    }
    return false;
  }

  const concluida = laco();
  return {
    concluida,
    aguardarTentativa() {
      return pronto ? Promise.resolve() : tentativaAtual.then(() => undefined);
    },
  };
}

/**
 * Embrulha o nucleo para que um SendMessage que chegue durante a tentativa de descoberta
 * do boot espere essa tentativa terminar (o probe `server/discover` fica fora da Task).
 */
export function servicoAposDescoberta(servico: ServicoAgente, descoberta: DescobertaMcp): ServicoAgente {
  return {
    async enviarMensagem(params, ctx) {
      await descoberta.aguardarTentativa();
      return servico.enviarMensagem(params, ctx);
    },
    obterTarefa(id) {
      return servico.obterTarefa(id);
    },
  };
}
