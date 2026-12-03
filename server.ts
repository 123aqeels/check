import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getApiApp } from './server/app.js';
import { ensureDailyAutoBackup, flushExcelNow } from './server/db.js';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = await getApiApp();
  await ensureDailyAutoBackup();

  // Check daily backup every 6 hours while running on local plant server
  setInterval(() => {
    void ensureDailyAutoBackup();
  }, 6 * 60 * 60 * 1000);

  const handleShutdown = () => {
    try {
      flushExcelNow();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hub Plant Access Security Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Hub Plant server:', err);
  process.exit(1);
});
