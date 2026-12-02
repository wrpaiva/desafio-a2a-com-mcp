import { describe, expect, it } from 'vitest';
import { lerTraceparent, type Traceparent } from '../src/observability/traceparent.js';
import type { EstadoTarefa, Mensagem } from '../src/task/contrato.js';
import { gerarIdAleatorio, gerarIdSequencial } from '../src/task/ids.js';
import {
  ErroTransicao,
  novoRegistro,
  paraDto,
  registrarArtefato,
  registrarMensagem,
  transicaoValida,
  transitar,
  type RegistroTarefa,
} from '../src/task/registro.js';
import { criarStoreTarefas } from '../src/task/store.js';

const TRACE = lerTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01') as Traceparent;
const SENTINELA = 'SENTINELA-REQUEST-STATE-0123456789abcdef0123456789abcdef';

const msgUsuario: Mensagem = { messageId: 'msg-u1', role: 'ROLE_USER', parts: [{ text: 'reservar ...' }] };
const msgAgente = (texto: string): Mensagem => ({
  messageId: `msg-${texto.length}`,
  role: 'ROLE_AGENT',
  parts: [{ text: texto }],
  taskId: 'task-1',
  contextId: 'ctx-1',
});

function registro(): RegistroTarefa {
  return novoRegistro({ id: 'task-1', contextId: 'ctx-1', traceparent: TRACE, mensagemUsuario: msgUsuario });
}

const TODOS: EstadoTarefa[] = [
  'TASK_STATE_SUBMITTED',
  'TASK_STATE_WORKING',
  'TASK_STATE_INPUT_REQUIRED',
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
];

describe('maquina de estados', () => {
  it('caminho feliz SUBMITTED -> WORKING -> INPUT_REQUIRED -> INPUT_REQUIRED -> WORKING -> COMPLETED', () => {
    const r = registro();
    expect(r.estado).toBe('TASK_STATE_SUBMITTED');
    transitar(r, 'TASK_STATE_WORKING');
    transitar(r, 'TASK_STATE_INPUT_REQUIRED', msgAgente('alternativas: a'));
    transitar(r, 'TASK_STATE_INPUT_REQUIRED', msgAgente('alternativas: a'));
    transitar(r, 'TASK_STATE_WORKING');
    expect(r.mensagemStatus).toBeUndefined();
    transitar(r, 'TASK_STATE_COMPLETED', msgAgente('ok'));
    expect(r.estado).toBe('TASK_STATE_COMPLETED');
    expect(r.historico).toHaveLength(4);
  });

  it('tabela de transicoes permitidas', () => {
    const permitidas = TODOS.flatMap((de) => TODOS.filter((para) => transicaoValida(de, para)).map((para) => `${de}>${para}`));
    expect(permitidas.sort()).toEqual(
      [
        'TASK_STATE_SUBMITTED>TASK_STATE_WORKING',
        'TASK_STATE_WORKING>TASK_STATE_COMPLETED',
        'TASK_STATE_WORKING>TASK_STATE_FAILED',
        'TASK_STATE_WORKING>TASK_STATE_CANCELED',
        'TASK_STATE_WORKING>TASK_STATE_INPUT_REQUIRED',
        'TASK_STATE_INPUT_REQUIRED>TASK_STATE_WORKING',
        'TASK_STATE_INPUT_REQUIRED>TASK_STATE_INPUT_REQUIRED',
      ].sort(),
    );
  });

  it('transicao invalida lanca ErroTransicao e nao muda o estado', () => {
    const r = registro();
    expect(() => transitar(r, 'TASK_STATE_COMPLETED')).toThrow(ErroTransicao);
    expect(r.estado).toBe('TASK_STATE_SUBMITTED');
    transitar(r, 'TASK_STATE_WORKING');
    expect(() => transitar(r, 'TASK_STATE_SUBMITTED')).toThrow(/Transicao invalida/);
  });

  it.each(['TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED'] as const)(
    'estado terminal %s e imutavel',
    (terminal) => {
      const r = registro();
      transitar(r, 'TASK_STATE_WORKING');
      transitar(r, terminal, msgAgente('fim'));
      for (const para of TODOS) expect(() => transitar(r, para)).toThrow(ErroTransicao);
      expect(() => registrarMensagem(r, msgUsuario)).toThrow(ErroTransicao);
      expect(() => registrarArtefato(r, { artifactId: 'a', name: 'reserva', parts: [] })).toThrow(ErroTransicao);
      expect(r.estado).toBe(terminal);
      expect(r.historico).toHaveLength(2);
    },
  );
});

describe('paraDto', () => {
  it('copia profunda so com campos publicos; pendente nunca aparece', () => {
    const r = registro();
    transitar(r, 'TASK_STATE_WORKING');
    r.politica = '2026-11-01';
    r.pendente = { toolName: 'reservar_sala', argumentos: { sala: 'x' }, chave: 'k', requestState: SENTINELA, alternativas: ['a'] };
    transitar(r, 'TASK_STATE_INPUT_REQUIRED', msgAgente('alternativas: a'));
    const dto = paraDto(r);
    expect(Object.keys(dto).sort()).toEqual(['artifacts', 'contextId', 'history', 'id', 'status']);
    expect(dto.status).toEqual({ state: 'TASK_STATE_INPUT_REQUIRED', message: msgAgente('alternativas: a') });
    const json = JSON.stringify(dto);
    expect(json).not.toContain(SENTINELA);
    expect(json).not.toContain('pendente');
    expect(json).not.toContain('traceparent');
    expect(json).not.toContain(TRACE.traceId);

    // copia: mexer no registro depois nao altera o DTO ja devolvido
    (r.historico[0]?.parts as { text: string }[])[0]!.text = 'mudou';
    r.historico.push(msgUsuario);
    expect(dto.history).toHaveLength(2);
    expect(dto.history[0]?.parts[0]?.text).toBe('reservar ...');
  });

  it('sem mensagem de status, status so tem state', () => {
    expect(paraDto(registro()).status).toEqual({ state: 'TASK_STATE_SUBMITTED' });
  });
});

describe('store e ids', () => {
  it('insere, obtem, recusa duplicata', () => {
    const s = criarStoreTarefas();
    const r = registro();
    s.inserir(r);
    expect(s.obter('task-1')).toBe(r);
    expect(s.existe('task-2')).toBe(false);
    expect(() => s.inserir(registro())).toThrow(/duplicada/);
  });

  it('acima do limite, remove primeiro as TERMINAIS mais antigas, depois as PAUSADAS; nunca WORKING', () => {
    const s = criarStoreTarefas({ limite: 3 });
    const mk = (id: string, estado: EstadoTarefa): RegistroTarefa => {
      const r = novoRegistro({ id, contextId: 'ctx-1', traceparent: TRACE, mensagemUsuario: msgUsuario });
      r.estado = estado;
      return r;
    };
    s.inserir(mk('pausada', 'TASK_STATE_INPUT_REQUIRED'));
    s.inserir(mk('velha', 'TASK_STATE_COMPLETED'));
    s.inserir(mk('media', 'TASK_STATE_FAILED'));
    s.inserir(mk('nova', 'TASK_STATE_WORKING'));
    expect(s.existe('velha')).toBe(false);
    expect(['pausada', 'media', 'nova'].every((id) => s.existe(id))).toBe(true);
    s.inserir(mk('outra', 'TASK_STATE_INPUT_REQUIRED'));
    expect(s.existe('media')).toBe(false);
    // sem terminais: sai a pausada mais antiga (a WORKING mais antiga fica)
    s.inserir(mk('mais', 'TASK_STATE_WORKING'));
    expect(s.existe('pausada')).toBe(false);
    expect(['nova', 'outra', 'mais'].every((id) => s.existe(id))).toBe(true);
    s.inserir(mk('ultima', 'TASK_STATE_WORKING'));
    expect(s.existe('outra')).toBe(false);
    // so sobraram WORKING: o limite e excedido em vez de perder chamada em andamento
    s.inserir(mk('extra', 'TASK_STATE_WORKING'));
    expect(['nova', 'mais', 'ultima', 'extra'].every((id) => s.existe(id))).toBe(true);
  });

  it('pausas repetidas nao crescem sem limite: o store fica no limite', () => {
    const s = criarStoreTarefas({ limite: 50 });
    for (let i = 0; i < 500; i++) {
      const r = novoRegistro({ id: `p-${i}`, contextId: 'ctx-1', traceparent: TRACE, mensagemUsuario: msgUsuario });
      r.estado = 'TASK_STATE_INPUT_REQUIRED';
      s.inserir(r);
    }
    expect(s.existe('p-449')).toBe(false);
    expect(s.existe('p-450')).toBe(true);
    expect(s.existe('p-499')).toBe(true);
  });

  it('ids no formato <prefixo>-<12 hex>', () => {
    expect(gerarIdAleatorio('task')).toMatch(/^task-[0-9a-f]{12}$/);
    expect(gerarIdAleatorio('ctx')).toMatch(/^ctx-[0-9a-f]{12}$/);
    const g = gerarIdSequencial();
    expect([g('task'), g('task'), g('msg')]).toEqual(['task-000000000001', 'task-000000000002', 'msg-000000000001']);
  });
});
