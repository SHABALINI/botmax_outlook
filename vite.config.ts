import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'public/assets',
    rollupOptions: {
      input: 'frontend/main.ts',
      output: { entryFileNames: 'app.js', assetFileNames: 'app[extname]' },
    },
  },
});
