/**
 * Agent Card A2A v1.0 (forma exata de exemplos/wire/07), publicado em
 * `/.well-known/agent-card.json`. Sem securitySchemes, sem card estendido,
 * e nada de estado interno de Task.
 */

export interface InterfaceSuportada {
  readonly url: string;
  readonly protocolBinding: 'JSONRPC';
  readonly protocolVersion: '1.0';
}

export interface Skill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly inputModes: readonly string[];
  readonly outputModes: readonly string[];
  readonly examples: readonly string[];
}

export interface AgentCard {
  readonly name: string;
  readonly description: string;
  readonly provider: { readonly organization: string; readonly url: string };
  readonly version: string;
  readonly supportedInterfaces: readonly InterfaceSuportada[];
  readonly capabilities: {
    readonly streaming: false;
    readonly pushNotifications: false;
    readonly extendedAgentCard: false;
  };
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
  readonly skills: readonly Skill[];
}

/** @param urlPublica endpoint JSON-RPC publico (ex.: http://localhost:7300/a2a). */
export function criarAgentCard(urlPublica: URL | string): AgentCard {
  return {
    name: 'Central de Salas',
    description: 'Reserva salas de reuniao da Hill Valley Tech.',
    provider: { organization: 'Hill Valley Tech', url: 'https://hillvalley.example' },
    version: '1.0.0',
    supportedInterfaces: [{ url: String(urlPublica), protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [
      {
        id: 'reservar-sala',
        name: 'Reservar sala',
        description: 'Reserva uma sala em um intervalo. Se houver conflito, pergunta qual alternativa usar.',
        tags: ['salas', 'agenda'],
        inputModes: ['text/plain'],
        outputModes: ['text/plain'],
        examples: [
          'reservar sala=sala-garagem inicio=2026-11-03T14:00:00-03:00 fim=2026-11-03T15:00:00-03:00 responsavel=Marty',
        ],
      },
    ],
  };
}
