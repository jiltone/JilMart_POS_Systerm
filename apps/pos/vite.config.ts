import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// The POS app is served by the JilMart server at /app. During development
// (`npm run dev:pos`) Vite runs on :5173 and forwards API calls to :3000.
const SERVER = process.env.JILMART_SERVER || 'http://localhost:3000';

export default defineConfig({
  base: '/app/',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': SERVER,
      '/sw.js': SERVER,
      '/icons': SERVER,
      '/manifest.webmanifest': SERVER,
      '/till-launcher.bat': SERVER,
    },
  },
  // The shared pricing engine / LankaQR are CommonJS (UMD) so the server can
  // require them; let Vite convert them for the browser.
  optimizeDeps: { include: ['@jilmart/shared/pricing', '@jilmart/shared/lankaqr', 'qrcode-generator'] },
  build: {
    outDir: 'dist',
    commonjsOptions: { include: [/packages[\\/]shared/, /node_modules/] },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
