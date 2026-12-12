import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Each file starts its own server; give it time to boot and migrate
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Tests inside a file build on each other (open shift → sell → refund…)
    sequence: { concurrent: false },
  },
});
