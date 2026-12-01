import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { ServicoSalas } from '../domain/contrato.js';
import { resultadoJson } from './resultado.js';

export const SalaOut = z.object({
  id: z.string(),
  nome: z.string(),
  capacidade: z.number().int(),
  recursos: z.array(z.string()),
});

export const ListaDeSalas = z.object({ salas: z.array(SalaOut) });

export function registrarListarSalas(server: McpServer, servico: ServicoSalas): void {
  server.registerTool(
    'listar_salas',
    {
      description: 'Lista todas as salas com capacidade e recursos.',
      inputSchema: z.object({}),
      outputSchema: ListaDeSalas,
    },
    () =>
      resultadoJson({
        salas: servico.listarSalas().map((s) => ({
          id: s.id,
          nome: s.nome,
          capacidade: s.capacidade,
          recursos: [...s.recursos],
        })),
      }),
  );
}
