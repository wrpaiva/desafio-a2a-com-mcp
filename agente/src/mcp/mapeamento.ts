/**
 * Traducao do resultado cru do SDK MCP para o contrato do agente.
 *
 * Funcoes puras: validam a forma do que veio do servidor e nunca conhecem regra de sala.
 * Qualquer coisa fora do formato esperado vira ErroMcp (sem ecoar o requestState).
 */
import { ErroMcp, type ResultadoTool } from './contrato.js';

type Objeto = Record<string, unknown>;

function ehObjeto(v: unknown): v is Objeto {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Nomes das tools anunciadas em um resultado de tools/list. */
export function nomesDasTools(resultado: unknown): string[] {
  if (!ehObjeto(resultado) || !Array.isArray(resultado['tools'])) {
    throw new ErroMcp('Resposta malformada de tools/list: campo tools ausente');
  }
  return resultado['tools'].map((tool) => {
    if (!ehObjeto(tool) || typeof tool['name'] !== 'string' || tool['name'] === '') {
      throw new ErroMcp('Resposta malformada de tools/list: tool sem name');
    }
    return tool['name'];
  });
}

const LINHA_VERSAO = /^versao:[ \t]*(\S(?:.*\S)?)[ \t]*$/;

/** Extrai `<valor>` da primeira linha `versao: <valor>` do texto da politica. */
export function extrairVersaoPolitica(resultado: unknown, uri: string): string {
  if (!ehObjeto(resultado) || !Array.isArray(resultado['contents'])) {
    throw new ErroMcp(`Resposta malformada de resources/read ${uri}: campo contents ausente`);
  }
  const bloco: unknown = resultado['contents'].find((c) => ehObjeto(c) && typeof c['text'] === 'string');
  if (!ehObjeto(bloco) || typeof bloco['text'] !== 'string') {
    throw new ErroMcp(`Resposta malformada de resources/read ${uri}: sem conteudo de texto`);
  }
  const primeiraLinha = bloco['text'].split(/\r?\n/, 1)[0] ?? '';
  const casamento = LINHA_VERSAO.exec(primeiraLinha);
  if (!casamento?.[1]) {
    throw new ErroMcp(`Politica ${uri} sem a linha "versao: <valor>" no inicio`);
  }
  return casamento[1];
}

function mapearCompleto(r: Objeto): ResultadoTool {
  const isError = r['isError'];
  if (isError !== undefined && typeof isError !== 'boolean') {
    throw new ErroMcp('Resultado malformado de tools/call: isError nao booleano');
  }
  const content = r['content'];
  if (!Array.isArray(content)) {
    throw new ErroMcp('Resultado malformado de tools/call: content ausente');
  }
  const textos: string[] = [];
  for (const bloco of content) {
    if (!ehObjeto(bloco) || typeof bloco['type'] !== 'string') {
      throw new ErroMcp('Resultado malformado de tools/call: bloco de content invalido');
    }
    if (bloco['type'] === 'text') {
      if (typeof bloco['text'] !== 'string') {
        throw new ErroMcp('Resultado malformado de tools/call: bloco text sem texto');
      }
      textos.push(bloco['text']);
    }
  }
  const base = { tipo: 'completo', isError: isError ?? false, texto: textos.join('\n') } as const;
  const estruturado = r['structuredContent'];
  if (estruturado === undefined) return base;
  if (!ehObjeto(estruturado)) {
    throw new ErroMcp('Resultado malformado de tools/call: structuredContent nao e objeto');
  }
  return { ...base, estruturado };
}

function extrairAlternativas(sala: unknown): string[] {
  if (!ehObjeto(sala)) {
    throw new ErroMcp('input_required malformado: requestedSchema sem a propriedade sala');
  }
  const enumeracao = sala['enum'];
  if (enumeracao !== undefined) {
    if (
      !Array.isArray(enumeracao) ||
      enumeracao.length === 0 ||
      !enumeracao.every((v): v is string => typeof v === 'string')
    ) {
      throw new ErroMcp('input_required malformado: enum de sala invalido');
    }
    return [...enumeracao];
  }
  const constante = sala['const'];
  if (typeof constante === 'string') return [constante];
  throw new ErroMcp('input_required malformado: sala sem enum nem const');
}

function mapearInputRequired(r: Objeto): ResultadoTool {
  const requestState = r['requestState'];
  if (typeof requestState !== 'string' || requestState === '') {
    throw new ErroMcp('input_required malformado: requestState ausente');
  }
  const pedidos = r['inputRequests'];
  if (!ehObjeto(pedidos)) {
    throw new ErroMcp('input_required malformado: inputRequests ausente');
  }
  const entradas = Object.entries(pedidos);
  const [entrada] = entradas;
  if (entradas.length !== 1 || entrada === undefined) {
    throw new ErroMcp(`input_required malformado: esperado 1 inputRequest, recebido ${entradas.length}`);
  }
  const [chave, pedido] = entrada;
  if (!ehObjeto(pedido) || pedido['method'] !== 'elicitation/create' || !ehObjeto(pedido['params'])) {
    throw new ErroMcp('input_required malformado: inputRequest nao e elicitation/create');
  }
  const params = pedido['params'];
  // Pela spec, `mode` ausente significa form; qualquer outro modo (ex.: url) nao e suportado.
  if (params['mode'] !== undefined && params['mode'] !== 'form') {
    throw new ErroMcp('input_required malformado: elicitation fora do modo form');
  }
  const schema = params['requestedSchema'];
  if (!ehObjeto(schema) || !ehObjeto(schema['properties'])) {
    throw new ErroMcp('input_required malformado: requestedSchema ausente');
  }
  const alternativas = extrairAlternativas(schema['properties']['sala']);
  const mensagem = params['message'];
  return {
    tipo: 'input_required',
    chave,
    alternativas,
    requestState,
    ...(typeof mensagem === 'string' ? { mensagem } : {}),
  };
}

/** Mapeia o resultado de tools/call (complete ou input_required) para ResultadoTool. */
export function mapearResultadoTool(resultado: unknown): ResultadoTool {
  if (!ehObjeto(resultado)) {
    throw new ErroMcp('Resultado malformado de tools/call: nao e objeto');
  }
  // O cliente do SDK remove `resultType: "complete"` ao normalizar; ausente equivale a complete.
  const tipo = resultado['resultType'];
  if (tipo === 'input_required') return mapearInputRequired(resultado);
  if (tipo === undefined || tipo === 'complete') return mapearCompleto(resultado);
  throw new ErroMcp('Resultado malformado de tools/call: resultType desconhecido');
}
