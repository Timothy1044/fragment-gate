import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

const include = ['test/**/*.test.ts'];

const config: ViteUserConfig = defineConfig({
  test: {
    projects: [
      { test: { name: 'node', include } },
      {
        plugins: [cloudflareTest({ miniflare: { compatibilityDate: '2026-12-01' } })],
        // client.test.ts evaluates browser code from a string, which workerd forbids.
        test: { name: 'workerd', include, exclude: ['test/client.test.ts'] },
      },
    ],
  },
});

export default config;
