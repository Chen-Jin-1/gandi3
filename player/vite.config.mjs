// player/vite.config.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

export default {
  root: repoRoot,
  build: {
    lib: {
      entry: path.resolve(repoRoot, 'player/main.js'),
      formats: ['es'],
      fileName: () => 'gandi3-player.js',
    },
    outDir: path.resolve(repoRoot, 'player/dist'),
    emptyOutDir: true,
    target: 'es2020',
    minify: false,
  },
  resolve: {
    alias: {
      '@gandi3/vm': path.resolve(repoRoot, 'packages/vm/src'),
      '@gandi3/render': path.resolve(repoRoot, 'packages/render/src'),
    },
  },
};
