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

/** Teto de caracteres por valor do cliente numa linha de log (o resto vira `...`). */
export const LIMITE_VALOR_LOG = 256;
/** Teto para mensagens de erro (onerror do SDK), que podem citar valores do cliente. */
export const LIMITE_MENSAGEM_LOG = 1024;

/**
 * Caracteres que quebram ou disfarcam a linha: controles C0, DEL e C1, separadores de
 * linha/paragrafo (U+2028/U+2029) e formatos invisiveis/bidi (U+200B-U+200F,
 * U+202A-U+202E, U+2066-U+2069, U+FEFF). Todos viram `?`.
 */
// eslint-disable-next-line no-control-regex
const PERIGOSOS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Corta em `limite` unidades UTF-16 (sem partir um par substituto) e marca com `...`. */
function truncado(valor: string, limite: number): string {
  if (valor.length <= limite) return valor;
  const corte = /[\ud800-\udbff]/.test(valor.charAt(limite - 1)) ? limite - 1 : limite;
  return `${valor.slice(0, corte)}...`;
}

/** Remove caracteres de controle/invisiveis para que um valor do cliente nao quebre a linha do log. */
function limpo(valor: string): string {
  return valor.replace(PERIGOSOS, '?');
}

/**
 * Texto livre (ex.: `erro.message` do SDK, que cita o `method` do corpo) pronto para uma
 * linha de log: sem quebra de linha nem caracteres invisiveis, e com tamanho limitado.
 */
export function textoSeguroParaLog(valor: string, limite = LIMITE_MENSAGEM_LOG): string {
  return limpo(truncado(valor, limite));
}

/**
 * JSON numa unica palavra e sem `=` literal: `=` e espacos viram escapes `\uXXXX`, que
 * decodificam igual. Assim o valor continua sendo um token so (`id=[^ ]+`) e um grep por
 * `traceparent=00-<trace>` nao casa com texto do cliente dentro de aspas.
 */
function jsonEmUmToken(json: string): string {
  return limpo(json).replace(/[\s=]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Valor de campo `k=v` vindo do cliente. Mesmo estilo do `formatarLinhaLog` do agente:
 * vazio ou com espaco, `"`, `=` ou `\` sai como string JSON, para que um metodo como
 * `tools/list traceparent=00-...` nao forje um campo novo na linha. Valores comuns
 * (tools/call, reservar_sala, politica://uso, 00-...-01) saem sem aspas, como antes.
 */
function valorDeCampo(valor: string): string {
  const texto = limpo(truncado(valor, LIMITE_VALOR_LOG));
  return texto === '' || /[\s"=\\]/.test(texto) ? jsonEmUmToken(JSON.stringify(texto)) : texto;
}

export function formatarLinhaRequest(mensagem: unknown, nomeHeader?: string): string {
  const metodo = campo(mensagem, 'method');
  const id = campo(mensagem, 'id');
  const traceparent = campo(campo(campo(mensagem, 'params'), '_meta'), 'traceparent');
  const partes = [
    `method=${typeof metodo === 'string' ? valorDeCampo(metodo) : '-'}`,
    `id=${id === undefined ? '-' : jsonEmUmToken(truncado(JSON.stringify(id), LIMITE_VALOR_LOG))}`,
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
