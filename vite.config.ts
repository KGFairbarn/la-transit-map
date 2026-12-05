import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Use relative base './' so the build works on any GitHub Pages path
// (https://<user>.github.io/<repo>/) as well as custom domains and local preview.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          maplibre: ['maplibre-gl'],
          react: ['react', 'react-dom'],
        },
      },
    },
  },
});
