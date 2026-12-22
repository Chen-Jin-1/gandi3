import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  build: {
    lib: {
      entry: path.resolve(__dirname, 'main.js'),
      formats: ['es'],
      fileName: () => 'gandi3-player.js',
    },
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2020',
    minify: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) return 'vendor';
        },
      },
    },
  },
  resolve: {
    alias: {
      // 兜底：如果 VM 源码内部还用 @gandi3/vm 自引用，映射到源码
      '@gandi3/vm': path.resolve(__dirname, '../packages/vm/src'),
      '@gandi3/render': path.resolve(__dirname, '../packages/render/src'),
    },
  },
});
