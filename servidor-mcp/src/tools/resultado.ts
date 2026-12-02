/**
 * Montagem dos resultados de tool: structuredContent + um unico bloco de texto
 * com o mesmo JSON (o validador faz json.loads do texto e compara).
 */
import type { CallToolResult } from '@modelcontextprotocol/server';
import { ErroDominio } from '../domain/contrato.js';

/** Resultado de sucesso: o texto e o structuredContent serializado (JSON.stringify, indentado com 2). */
export function resultadoJson(dados: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(dados, null, 2) }],
    structuredContent: dados,
  };
}

/** Erro de execucao da tool (isError), com a mensagem exata no bloco de texto. */
export function resultadoErro(mensagem: string): CallToolResult {
  return { content: [{ type: 'text', text: mensagem }], isError: true };
}

/**
 * Executa a regra de dominio e traduz ErroDominio em resultado isError.
 * Qualquer outro erro sobe: o SDK o converte em isError generico (falha inesperada).
 */
export function comErroDeDominio<T>(executar: () => T, emSucesso: (valor: T) => CallToolResult): CallToolResult {
  let valor: T;
  try {
    valor = executar();
  } catch (erro) {
    if (erro instanceof ErroDominio) return resultadoErro(erro.message);
    throw erro;
  }
  return emSucesso(valor);
}
