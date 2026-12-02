import * as z from 'zod';

/**
 * Limites de tamanho das strings de entrada das tools (aparecem como minLength/maxLength
 * no inputSchema publicado em tools/list).
 *
 * Motivo: sem teto, um `responsavel` de megabytes ficava guardado na memoria para sempre e,
 * num conflito, virava um requestState maior que o limite de corpo HTTP, entao o retry
 * levava 413 e a pausa nunca concluia. Com os tetos, todo pedido que pausou cabe no retry.
 *
 * Violacao vira `isError` do proprio SDK ("Input validation error: ..."), antes do handler.
 * Consequencia aceita: um id de sala com mais de 64 caracteres recebe esse erro de schema em
 * vez de "Sala inexistente: <id>". O enunciado e o validador so usam ids curtos (o maior e
 * `sala-delorean`) e horarios ISO de 25 caracteres, entao nenhuma mensagem canonica muda.
 * Sem trim: o tamanho e medido como chegou; vazio e rejeitado (min 1), o que garante ao
 * dominio um `responsavel` nao vazio.
 */
export const LIMITES_ENTRADA = { sala: 64, horario: 40, responsavel: 200 } as const;

const texto = (max: number) => z.string().min(1).max(max);

export const campoSala = texto(LIMITES_ENTRADA.sala);
export const campoHorario = texto(LIMITES_ENTRADA.horario);
export const campoResponsavel = texto(LIMITES_ENTRADA.responsavel);
