import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  plugins: [react()], publicDir: false,
  build: { outDir: 'dist-demo', emptyOutDir: true, sourcemap: false,
    rollupOptions: { input: fileURLToPath(new URL('./demo.html', import.meta.url)) } },
});
