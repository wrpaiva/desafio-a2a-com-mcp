/**
 * Descoberta MCP no boot do agente.
 *
 * Na primeira conexao o SDK MCP manda um probe `server/discover` sem traceparent. Se isso
 * acontecesse dentro da primeira Task, o log do servidor MCP teria um request daquela Task
 * sem trace-id. Por isso o agente conecta e faz `tools/list` uma vez no boot, sem
 * traceparent, antes de atender Task. Se o MCP ainda nao estiver de pe, tenta de novo com
 * backoff exponencial (sem derrubar o processo) ate conseguir ou ate o sinal abortar. Um
 * SendMessage que chegue antes do sucesso antecipa a proxima tentativa (`garantirTentativa`).
 */
import { setTimeout as dormir } from 'node:timers/promises';
import type { ClienteMcp } from '../mcp/contrato.js';
import type { ServicoAgente } from '../task/contrato.js';
import type { FuncaoLog } from '../observability/traceparent.js';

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
  /**
   * Para quem vai abrir uma Task: se a descoberta ainda nao deu certo, garante UMA
   * tentativa terminada depois desta chamada. Tentativa em andamento: espera por ela.
   * Laco dormindo no backoff: acorda-o para tentar ja e espera essa tentativa. Nunca
   * rejeita e nunca espera mais que uma tentativa (o MCP pode continuar fora).
   */
  garantirTentativa(): Promise<void>;
}

export function iniciarDescobertaMcp(opcoes: OpcoesDescoberta): DescobertaMcp {
  const { clienteMcp, log, sinal } = opcoes;
  const atrasoMaximo = opcoes.atrasoMaximoMs ?? 5000;
  let atraso = opcoes.atrasoInicialMs ?? 250;
  let tentativaAtual: Promise<boolean> = Promise.resolve(false);
  let emTentativa = false;
  let pronto = false;
  let encerrado = false;
  /** Pedido de tentativa imediata (pula/interrompe o proximo backoff). */
  let tentarJa = false;
  /** Interrompe o sono do backoff em curso, se houver. */
  let acordar: (() => void) | undefined;
  /** Quem espera o fim da PROXIMA tentativa (pedida durante o backoff). */
  let aguardandoProxima: (() => void)[] = [];

  function liberarAguardando(): void {
    const fila = aguardandoProxima;
    aguardandoProxima = [];
    for (const r of fila) r();
  }

  async function dormirBackoff(): Promise<void> {
    if (tentarJa) return;
    const despertador = new AbortController();
    acordar = () => despertador.abort();
    const sinais = sinal === undefined ? [despertador.signal] : [despertador.signal, sinal];
    try {
      await dormir(atraso, undefined, { signal: AbortSignal.any(sinais) });
    } catch {
      // acordado (tentativa imediata) ou abortado (checado no laco)
    } finally {
      acordar = undefined;
    }
  }

  const abortado = (): boolean => sinal?.aborted === true;

  async function laco(): Promise<boolean> {
    for (let n = 1; !abortado(); n++) {
      tentarJa = false;
      emTentativa = true;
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
      const ok = await tentativaAtual;
      emTentativa = false;
      if (ok) pronto = true;
      liberarAguardando();
      if (ok) return true;
      await dormirBackoff();
      if (abortado()) break;
      atraso = Math.min(atraso * 2, atrasoMaximo);
    }
    return false;
  }

  const concluida = laco().finally(() => {
    encerrado = true;
    liberarAguardando();
  });
  return {
    concluida,
    aguardarTentativa() {
      return pronto ? Promise.resolve() : tentativaAtual.then(() => undefined);
    },
    garantirTentativa() {
      if (pronto || encerrado) return Promise.resolve();
      if (emTentativa) return tentativaAtual.then(() => undefined);
      return new Promise<void>((resolve) => {
        aguardandoProxima.push(resolve);
        tentarJa = true;
        acordar?.();
      });
    },
  };
}

/**
 * Embrulha o nucleo para que um SendMessage nunca dispare o probe `server/discover` do SDK
 * dentro da Task (sem traceparent): se a descoberta do boot ainda nao deu certo (MCP subiu
 * depois do agente), o SendMessage espera uma tentativa de descoberta, acordando o backoff
 * se preciso. Se o MCP continuar fora, segue como antes (a Task falha com a mensagem generica).
 */
export function servicoAposDescoberta(servico: ServicoAgente, descoberta: DescobertaMcp): ServicoAgente {
  return {
    async enviarMensagem(params, ctx) {
      await descoberta.garantirTentativa();
      return servico.enviarMensagem(params, ctx);
    },
    obterTarefa(id) {
      return servico.obterTarefa(id);
    },
  };
}
