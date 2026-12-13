import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// `--mode demo` swaps @forge/bridge for an in-browser copy of the backend,
// so the same UI runs locally against a simulated site.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react()],
  build: { outDir: 'build', emptyOutDir: true },
  resolve: mode === 'demo' ? { alias: { '@forge/bridge': fileURLToPath(new URL('./src/demoBridge.js', import.meta.url)) } } : {},
  server: { port: 5178, fs: { allow: ['../..'] } },
}));
