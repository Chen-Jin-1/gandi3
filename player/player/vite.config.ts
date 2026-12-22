import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  build: {
    lib: {
      entry: path.resolve(__dirname, 'main.ts'),
      formats: ['es'],
      fileName: () => 'gandi3-player-bundle.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: false,
      },
    },
    target: 'es2020',
    minify: false, // 先不压缩，方便调试；稳定后可开
  },
});
