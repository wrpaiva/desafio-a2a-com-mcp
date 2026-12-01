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
        test: {
          name: 'agente',
          root: './agente',
          include: ['test/**/*.test.ts'],
          environment: 'node',
        },
      },
    ],
  },
});
