import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { initializeDatabase } from './db.js';
import { createApiRouter } from './routes.js';

dotenv.config();

let cachedApp: express.Express | null = null;

export async function getApiApp(): Promise<express.Express> {
  await initializeDatabase();
  if (cachedApp) return cachedApp;

  const app = express();
  app.set('trust proxy', true);
  app.use(cookieParser());
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  // Verify same-origin on cookie-authenticated state-changing API requests
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.headers.origin;
      const hostHeader = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
      if (origin && hostHeader) {
        try {
          const originHost = new URL(origin).host.toLowerCase();
          const expectedHost = hostHeader.split(',')[0].trim().toLowerCase();
          if (originHost !== expectedHost) {
            res.status(403).json({ error: 'Cross-origin mutation blocked.' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid Origin header.' });
          return;
        }
      }
    }
    next();
  });

  app.use('/api', createApiRouter());

  app.use('/api', (err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API Error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message || 'Internal server error.' });
    }
  });

  cachedApp = app;
  return app;
}
