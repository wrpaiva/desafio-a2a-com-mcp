import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { carregarRepositorio, DADOS_DIR_PADRAO, proximoIdReserva } from '../src/repository/index.js';

const temporarios: string[] = [];

function copiaDados(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dados-salas-'));
  temporarios.push(dir);
  cpSync(DADOS_DIR_PADRAO, dir, { recursive: true });
  return dir;
}

afterEach(() => {
  for (const dir of temporarios.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('carregarRepositorio', () => {
  it('o diretorio padrao aponta para dados/ na raiz do repositorio', () => {
    expect(DADOS_DIR_PADRAO.replaceAll('\\', '/')).toMatch(/\/dados$/);
    const repo = carregarRepositorio();
    expect(repo.salas().map((s) => s.id)).toEqual([
      'sala-aquario',
      'sala-porao',
      'sala-garagem',
      'sala-fusca',
      'sala-mirante',
    ]);
  });

  it('carrega as reservas iniciais', () => {
    const repo = carregarRepositorio();
    expect(repo.reservas()).toEqual([
      { id: 'res-0001', sala: 'sala-garagem', inicio: '2026-11-03T14:00:00-03:00', fim: '2026-11-03T15:00:00-03:00', responsavel: 'Marty' },
      { id: 'res-0002', sala: 'sala-fusca', inicio: '2026-11-03T16:00:00-03:00', fim: '2026-11-03T17:00:00-03:00', responsavel: 'Jennifer' },
    ]);
  });

  it('devolve o texto integral da politica', () => {
    const repo = carregarRepositorio();
    expect(repo.politicaTexto()).toBe(readFileSync(join(DADOS_DIR_PADRAO, 'politica-de-uso.md'), 'utf8'));
  });

  it('adiciona reservas em memoria com o proximo id (res-0003, res-0004)', () => {
    const dir = copiaDados();
    const repo = carregarRepositorio({ dadosDir: dir });
    const a = repo.adicionar({ sala: 'sala-porao', inicio: 'i', fim: 'f', responsavel: 'Doc' });
    const b = repo.adicionar({ sala: 'sala-porao', inicio: 'i2', fim: 'f2', responsavel: 'Doc' });
    expect(a.id).toBe('res-0003');
    expect(b.id).toBe('res-0004');
    expect(repo.reservas().map((r) => r.id)).toEqual(['res-0001', 'res-0002', 'res-0003', 'res-0004']);
    // nada e gravado em disco
    expect(readFileSync(join(dir, 'reservas.json'), 'utf8')).toBe(readFileSync(join(DADOS_DIR_PADRAO, 'reservas.json'), 'utf8'));
  });

  it('repositorios distintos nao compartilham reservas', () => {
    const r1 = carregarRepositorio();
    const r2 = carregarRepositorio();
    r1.adicionar({ sala: 'sala-porao', inicio: 'i', fim: 'f', responsavel: 'Doc' });
    expect(r2.reservas()).toHaveLength(2);
  });

  it('continua a numeracao depois do maior id carregado', () => {
    const dir = copiaDados();
    writeFileSync(
      join(dir, 'reservas.json'),
      JSON.stringify([
        { id: 'res-0042', sala: 'sala-porao', inicio: 'a', fim: 'b', responsavel: 'X' },
        { id: 'res-0007', sala: 'sala-porao', inicio: 'c', fim: 'd', responsavel: 'Y' },
      ]),
    );
    const repo = carregarRepositorio({ dadosDir: dir });
    expect(repo.adicionar({ sala: 'sala-porao', inicio: 'e', fim: 'f', responsavel: 'Z' }).id).toBe('res-0043');
  });

  it('falha ao carregar quando a politica nao declara versao na primeira linha', () => {
    const dir = copiaDados();
    writeFileSync(join(dir, 'politica-de-uso.md'), '# sem versao\n');
    expect(() => carregarRepositorio({ dadosDir: dir })).toThrow(/versao/);
  });
});

describe('proximoIdReserva', () => {
  it('comeca em res-0001 sem reservas e preenche com zeros', () => {
    expect(proximoIdReserva([])).toBe('res-0001');
    expect(proximoIdReserva(['res-0002'])).toBe('res-0003');
    expect(proximoIdReserva(['res-0009', 'outro'])).toBe('res-0010');
  });
});
