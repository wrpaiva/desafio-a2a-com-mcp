/**
 * Resource `politica://uso` (text/markdown), com o texto integral de dados/politica-de-uso.md.
 * URI desconhecida: o SDK responde -32602 "Resource not found" nativamente.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { ServicoSalas } from '../domain/contrato.js';

export const URI_POLITICA = 'politica://uso';
export const MIME_POLITICA = 'text/markdown';

export function registrarPolitica(server: McpServer, servico: ServicoSalas): void {
  server.registerResource(
    'politica-de-uso',
    URI_POLITICA,
    {
      description: 'Politica de uso das salas. A primeira linha traz a versao (versao: <valor>).',
      mimeType: MIME_POLITICA,
    },
    (uri) => ({
      contents: [{ uri: uri.href, mimeType: MIME_POLITICA, text: servico.politica().texto }],
    }),
  );
}
