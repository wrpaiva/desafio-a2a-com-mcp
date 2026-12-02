import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { ServicoSalas } from '../domain/contrato.js';
import { campoHorario, campoSala } from './entrada.js';
import { comErroDeDominio, resultadoJson } from './resultado.js';

/** Limites de tamanho: ver entrada.ts. */
export const PedidoIntervaloIn = z.object({
  sala: campoSala,
  inicio: campoHorario,
  fim: campoHorario,
});

export const ConflitoOut = z.object({
  id: z.string(),
  inicio: z.string(),
  fim: z.string(),
  responsavel: z.string(),
});

export const DisponibilidadeOut = z.object({
  sala: z.string(),
  livre: z.boolean(),
  conflitos: z.array(ConflitoOut),
});

export function registrarConsultarDisponibilidade(server: McpServer, servico: ServicoSalas): void {
  server.registerTool(
    'consultar_disponibilidade',
    {
      description: 'Diz se uma sala esta livre no intervalo, e quais reservas conflitam.',
      inputSchema: PedidoIntervaloIn,
      outputSchema: DisponibilidadeOut,
    },
    (args) =>
      comErroDeDominio(
        () => servico.consultarDisponibilidade(args),
        (disp) =>
          resultadoJson({
            sala: args.sala,
            livre: disp.livre,
            conflitos: disp.conflitos.map((r) => ({
              id: r.id,
              inicio: r.inicio,
              fim: r.fim,
              responsavel: r.responsavel,
            })),
          }),
      ),
  );
}
