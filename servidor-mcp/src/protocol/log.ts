/**
 * Log de requests no stderr: uma linha por mensagem JSON-RPC recebida, com
 * metodo, id, Mcp-Name (quando houver) e params._meta.traceparent (ou "-").
 * So le campos do envelope: argumentos, requestState e segredos nunca sao logados.
 */

export type Escritor = (linha: string) => void;

export const escreverNoStderr: Escritor = (linha) => {
  process.stderr.write(`${linha}\n`);
};

function campo(obj: unknown, chave: string): unknown {
  return typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>)[chave] : undefined;
}

/** Remove caracteres de controle para que um valor do cliente nao quebre a linha do log. */
function limpo(valor: string): string {
  // eslint-disable-next-line no-control-regex
  return valor.replace(/[\u0000-\u001f\u007f]/g, '?');
}

export function formatarLinhaRequest(mensagem: unknown, nomeHeader?: string): string {
  const metodo = campo(mensagem, 'method');
  const id = campo(mensagem, 'id');
  const traceparent = campo(campo(campo(mensagem, 'params'), '_meta'), 'traceparent');
  const partes = [
    `method=${typeof metodo === 'string' ? limpo(metodo) : '-'}`,
    `id=${id === undefined ? '-' : limpo(JSON.stringify(id))}`,
  ];
  if (nomeHeader !== undefined && nomeHeader !== '') partes.push(`name=${limpo(nomeHeader)}`);
  partes.push(`traceparent=${typeof traceparent === 'string' ? limpo(traceparent) : '-'}`);
  return `[mcp] ${partes.join(' ')}`;
}

/** Uma linha por mensagem (aceita lote JSON-RPC). */
export function registrarRequests(corpo: unknown, nomeHeader: string | undefined, escrever: Escritor): void {
  for (const mensagem of Array.isArray(corpo) ? corpo : [corpo]) {
    escrever(formatarLinhaRequest(mensagem, nomeHeader));
  }
}
