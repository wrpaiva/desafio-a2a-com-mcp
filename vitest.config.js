import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'servidor-mcp',
          root: './servidor-mcp',
          include: ['test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        // Suite e2e caixa-preta: sobe servidor-mcp/dist/main.js. Fora do `npm test`;
        // rode com `npm run test:e2e` (faz o build antes).
        test: {
          name: 'servidor-mcp-e2e',
          root: './servidor-mcp',
          include: ['test/e2e/**/*.e2e.ts'],
          environment: 'node',
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'agente',
          root: './agente',
          include: ['test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        // Integracao do cliente MCP do agente contra servidor-mcp/dist/main.js. Fora do `npm test`.
        test: {
          name: 'agente-e2e',
          root: './agente',
          include: ['test/**/*.e2e.ts'],
          environment: 'node',
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        // E2e de SISTEMA: sobe servidor-mcp/dist e agente/dist como processos reais e fala
        // A2A + MCP por HTTP cru (e2e/*.e2e.ts). Fora do `npm test`; roda em `npm run test:e2e`.
        test: {
          name: 'sistema-e2e',
          root: './e2e',
          include: ['**/*.e2e.ts'],
          environment: 'node',
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
