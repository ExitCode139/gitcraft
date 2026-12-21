import { defineConfig } from 'vite';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { existsSync, readFileSync } from 'fs';

const rootDir = dirname(fileURLToPath(import.meta.url));

// Build marker (spec 2026-12-21-build-marker): scripts/generate-build-info.mjs
// writes build-info.json at prebuild/predev time; inject it as a JSON string
// literal so src/ui/build-info.ts can read it without a committed source
// file. Absent file (fresh clone before any build) -> no define -> the
// module's fallback applies.
const buildInfoPath = resolve(rootDir, 'build-info.json');
const buildInfoJson = existsSync(buildInfoPath) ? readFileSync(buildInfoPath, 'utf8') : null;

export default defineConfig({
  define: buildInfoJson ? { __GITCRAFT_BUILD__: JSON.stringify(buildInfoJson) } : {},
  resolve: {
    alias: {
      '@': resolve(rootDir, 'src'),
      '@stores': resolve(rootDir, 'src/stores'),
      '@services': resolve(rootDir, 'src/services'),
      '@types': resolve(rootDir, 'src/types'),
      '@utils': resolve(rootDir, 'src/utils'),
      '@styles': resolve(rootDir, 'src/styles'),
    },
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 1420,
    strictPort: true,
  },
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
});
