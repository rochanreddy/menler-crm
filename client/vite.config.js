import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5175, proxy: { '/api': process.env.CRM_API || 'http://localhost:4200' } },
});
