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

/**
 * JSON numa unica palavra e sem `=` literal: `=` e espacos viram escapes `\uXXXX`, que
 * decodificam igual. Assim o valor continua sendo um token so (`id=[^ ]+`) e um grep por
 * `traceparent=00-<trace>` nao casa com texto do cliente dentro de aspas.
 */
function jsonEmUmToken(valor: unknown): string {
  return limpo(JSON.stringify(valor)).replace(/[\s=]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Valor de campo `k=v` vindo do cliente. Mesmo estilo do `formatarLinhaLog` do agente:
 * vazio ou com espaco, `"`, `=` ou `\` sai como string JSON, para que um metodo como
 * `tools/list traceparent=00-...` nao forje um campo novo na linha. Valores comuns
 * (tools/call, reservar_sala, politica://uso, 00-...-01) saem sem aspas, como antes.
 */
function valorDeCampo(valor: string): string {
  const texto = limpo(valor);
  return texto === '' || /[\s"=\\]/.test(texto) ? jsonEmUmToken(texto) : texto;
}

export function formatarLinhaRequest(mensagem: unknown, nomeHeader?: string): string {
  const metodo = campo(mensagem, 'method');
  const id = campo(mensagem, 'id');
  const traceparent = campo(campo(campo(mensagem, 'params'), '_meta'), 'traceparent');
  const partes = [
    `method=${typeof metodo === 'string' ? valorDeCampo(metodo) : '-'}`,
    `id=${id === undefined ? '-' : jsonEmUmToken(id)}`,
  ];
  if (nomeHeader !== undefined && nomeHeader !== '') partes.push(`name=${valorDeCampo(nomeHeader)}`);
  partes.push(`traceparent=${typeof traceparent === 'string' ? valorDeCampo(traceparent) : '-'}`);
  return `[mcp] ${partes.join(' ')}`;
}

/** Uma linha por mensagem (aceita lote JSON-RPC). */
export function registrarRequests(corpo: unknown, nomeHeader: string | undefined, escrever: Escritor): void {
  for (const mensagem of Array.isArray(corpo) ? corpo : [corpo]) {
    escrever(formatarLinhaRequest(mensagem, nomeHeader));
  }
}
