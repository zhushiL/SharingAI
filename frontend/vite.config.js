import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: `http://127.0.0.1:${process.env.SHARINGAI_PORT || '8765'}`, ws: true },
    },
  },
  build: { outDir: 'dist' },
});
