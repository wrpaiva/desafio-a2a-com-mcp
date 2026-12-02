/**
 * Interpretacao do texto fixo das mensagens A2A. So formato textual: nenhuma
 * regra de dominio (id de sala, datas, janela, duracao) e conferida aqui, isso
 * e do servidor MCP. Valores sao devolvidos como vieram (sem normalizar datas).
 *
 * Formatos aceitos (README, "Comportamento esperado"):
 *   reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>
 *   escolha=<id>
 *   escolha=recusar
 *
 * Decisoes:
 * - Sensivel a maiusculas: `reservar`, `escolha`, as chaves e `recusar` em
 *   minusculas. `escolha=RECUSAR` e uma escolha da sala "RECUSAR".
 * - Ordem fixa das chaves (sala, inicio, fim, responsavel), exatamente uma de
 *   cada; chave faltando, duplicada, fora de ordem ou extra -> invalido.
 * - Espacos/tabs/quebras nas pontas sao ignorados; entre tokens, um ou mais
 *   espacos ou tabs. Nada de espaco em volta do `=`.
 * - sala/inicio/fim: um token sem espacos e nao vazio.
 * - responsavel: e a ultima chave e leva o resto da linha (trim), entao aceita
 *   nomes com espacos ou `=`. Nao vazio. Chave do pedido precedida de qualquer `\s`
 *   (inclusive NBSP, que tambem encerra os tokens acima) dentro dele e chave repetida
 *   depois do responsavel -> invalido (`responsavel=Marty sala=z` nao vira nome).
 * - Texto com quebra de linha interna -> invalido (uma mensagem, um comando).
 * - escolha: `<id>` nao vazio, sem espacos e sem `=`.
 */

export type Comando =
  | {
      readonly tipo: 'reservar';
      readonly sala: string;
      readonly inicio: string;
      readonly fim: string;
      readonly responsavel: string;
    }
  | { readonly tipo: 'escolha'; readonly sala: string }
  | { readonly tipo: 'recusar' }
  | { readonly tipo: 'invalido'; readonly motivo: string };

const FORMATO_RESERVAR = 'reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>';
const FORMATO_ESCOLHA = 'escolha=<id> ou escolha=recusar';

const RESERVAR =
  /^reservar[ \t]+sala=([^\s=]+)[ \t]+inicio=([^\s=]+)[ \t]+fim=([^\s=]+)[ \t]+responsavel=([^\r\n]*)$/;
const ESCOLHA = /^escolha=([^\s=]+)$/;
/** Chave do pedido repetida dentro do valor de responsavel (resto da linha). */
const CHAVE_REPETIDA = /\s(sala|inicio|fim|responsavel)=/;

function invalido(motivo: string): Comando {
  return { tipo: 'invalido', motivo };
}

export function interpretarMensagem(texto: string): Comando {
  const linha = texto.trim();
  if (linha === '') return invalido(`mensagem vazia; esperado: ${FORMATO_RESERVAR} | ${FORMATO_ESCOLHA}`);
  if (/[\r\n]/.test(linha)) return invalido('mensagem deve ter uma unica linha');

  if (/^reservar(\s|$)/.test(linha)) {
    const m = RESERVAR.exec(linha);
    const [, sala, inicio, fim, resto] = m ?? [];
    const responsavel = resto?.trim();
    if (sala === undefined || inicio === undefined || fim === undefined || !responsavel) {
      return invalido(`pedido mal formado; esperado: ${FORMATO_RESERVAR}`);
    }
    const repetida = CHAVE_REPETIDA.exec(resto ?? '')?.[1];
    if (repetida !== undefined) {
      return invalido(`chave ${repetida} repetida depois de responsavel; esperado: ${FORMATO_RESERVAR}`);
    }
    return { tipo: 'reservar', sala, inicio, fim, responsavel };
  }

  if (linha.startsWith('escolha')) {
    const sala = ESCOLHA.exec(linha)?.[1];
    if (sala === undefined) return invalido(`escolha mal formada; esperado: ${FORMATO_ESCOLHA}`);
    return sala === 'recusar' ? { tipo: 'recusar' } : { tipo: 'escolha', sala };
  }

  return invalido(`comando desconhecido; esperado: ${FORMATO_RESERVAR} | ${FORMATO_ESCOLHA}`);
}

/**
 * Junta o texto das partes de uma mensagem A2A v1.0 (`parts: [{ "text": "..." }]`)
 * com `\n`. Partes sem `text` string (data, url, arquivos, lixo) sao ignoradas;
 * entrada que nao e array resulta em `''`.
 */
export function textoDasPartes(parts: unknown): string {
  if (!Array.isArray(parts)) return '';
  const textos: string[] = [];
  for (const parte of parts) {
    if (typeof parte === 'object' && parte !== null && 'text' in parte) {
      const { text } = parte as { text: unknown };
      if (typeof text === 'string') textos.push(text);
    }
  }
  return textos.join('\n');
}
