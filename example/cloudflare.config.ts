import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'fragment-gate-example',
    compatibilityDate: '2026-12-01',
    entrypoint: './src/index.ts',
    // Without this, Cloudflare serves files in public/ directly and the gate never sees the request.
    assets: { runWorkerFirst: true },
    env: {
      AUTH_TOKEN: bindings.secret(),
      ASSETS: bindings.assets(),
    },
  },
});
