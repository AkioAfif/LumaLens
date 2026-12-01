import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Static app: `npm run build` writes dashboard/dist/, which any static host can serve.
// base './' keeps asset paths relative, so dist/ also works from a subfolder or an S3 website.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
