/** Implementacao de ServicoSalas sobre um RepositorioSalas. */
import { carregarRepositorio, lerVersaoPolitica, type RepositorioSalas } from '../repository/index.js';
import { ErroDominio, MENSAGENS, type Politica, type ServicoSalas } from './contrato.js';
import { alternativas, conflitos, validarPedido } from './regras.js';

export interface OpcoesServicoSalas {
  /** Diretorio com salas.json, reservas.json e politica-de-uso.md. Padrao: dados/ na raiz do repositorio. */
  readonly dadosDir?: string;
  /** Repositorio ja carregado (tem precedencia sobre dadosDir). */
  readonly repositorio?: RepositorioSalas;
}

export function criarServicoSalasCom(repo: RepositorioSalas): ServicoSalas {
  const texto = repo.politicaTexto();
  const politica: Politica = Object.freeze({ versao: lerVersaoPolitica(texto) ?? '', texto });

  return {
    listarSalas: () => repo.salas(),

    consultarDisponibilidade(pedido) {
      const { sala, intervalo } = validarPedido(repo.salas(), pedido);
      const encontrados = conflitos(repo.reservas(), sala.id, intervalo);
      return { livre: encontrados.length === 0, conflitos: encontrados };
    },

    reservar(pedido) {
      const { sala, intervalo } = validarPedido(repo.salas(), pedido);
      const reservas = repo.reservas();
      if (conflitos(reservas, sala.id, intervalo).length === 0) {
        const reserva = repo.adicionar({
          sala: pedido.sala,
          inicio: pedido.inicio,
          fim: pedido.fim,
          responsavel: pedido.responsavel,
        });
        return { tipo: 'criada', reserva };
      }
      const alts = alternativas(repo.salas(), reservas, sala, intervalo);
      if (alts.length === 0) throw new ErroDominio(MENSAGENS.semAlternativa);
      return { tipo: 'conflito', alternativas: alts };
    },

    politica: () => politica,
  };
}

export function criarServicoSalas(opts: OpcoesServicoSalas = {}): ServicoSalas {
  const repo = opts.repositorio ?? carregarRepositorio(opts.dadosDir === undefined ? {} : { dadosDir: opts.dadosDir });
  return criarServicoSalasCom(repo);
}
