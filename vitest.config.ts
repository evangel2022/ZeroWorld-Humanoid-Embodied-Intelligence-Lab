import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    environmentOptions: {
      // Keep Node's built-in AbortSignal/Request constructors aligned so
      // react-router navigation does not fail on jsdom's AbortSignal polyfill.
      jsdom: { globals: true },
    },
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    restoreMocks: true,
    reporters: ['default'],
  },
});
