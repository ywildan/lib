import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@studyshelf/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@studyshelf/parsers': path.resolve(__dirname, 'packages/parsers/src/index.ts'),
      '@studyshelf/ai/prompts': path.resolve(__dirname, 'packages/ai/src/prompts.ts'),
      '@studyshelf/ai': path.resolve(__dirname, 'packages/ai/src/index.ts'),
    },
  },
  test: {
    globals: true,
    include: [
      'packages/**/*.test.ts',
      'apps/server/**/*.test.ts',
      'apps/web/**/*.test.{ts,tsx}',
    ],
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**'],
    testTimeout: 15000,
  },
});
