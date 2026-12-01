import type { McpServer } from '@modelcontextprotocol/server';
import type { ServicoSalas } from '../domain/contrato.js';
import type { CodecEstado } from './conflito-reserva.js';
import { registrarConsultarDisponibilidade } from './consultar-disponibilidade.js';
import { registrarListarSalas } from './listar-salas.js';
import { registrarReservarSala } from './reservar-sala.js';

export function registrarTools(server: McpServer, servico: ServicoSalas, codec: CodecEstado): void {
  registrarListarSalas(server, servico);
  registrarConsultarDisponibilidade(server, servico);
  registrarReservarSala(server, servico, codec);
}
