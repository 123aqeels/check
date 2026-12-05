import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  IS_SERVERLESS,
  exportEncryptedSnapshot,
  getDbSyncMeta,
  importEncryptedSnapshot,
  initializeDatabase,
} from './db.js';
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
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (IS_SERVERLESS) {
      res.setHeader('X-Hub-Serverless', '1');
    }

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

    // Restore client-carried encrypted snapshot when hitting a cold/other serverless container
    if (
      IS_SERVERLESS &&
      req.body &&
      typeof req.body === 'object' &&
      !Array.isArray(req.body) &&
      typeof (req.body as Record<string, unknown>)._syncSnapshot === 'string'
    ) {
      const incomingSnapshot = String((req.body as Record<string, unknown>)._syncSnapshot);
      delete (req.body as Record<string, unknown>)._syncSnapshot;
      try {
        importEncryptedSnapshot(incomingSnapshot);
      } catch {
        // Ignore invalid or expired snapshot; route continues with current state
      }
    }

    const preMeta = getDbSyncMeta();
    res.setHeader('X-Hub-Db-Rev', String(preMeta.rev));
    res.setHeader('X-Hub-Db-State', preMeta.stateId);

    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      const postMeta = getDbSyncMeta();
      if (!res.headersSent) {
        res.setHeader('X-Hub-Db-Rev', String(postMeta.rev));
        res.setHeader('X-Hub-Db-State', postMeta.stateId);
      }

      const dbMutated =
        postMeta.rev !== preMeta.rev || postMeta.stateId !== preMeta.stateId;
      if (
        IS_SERVERLESS &&
        dbMutated &&
        res.statusCode < 400 &&
        req.path !== '/sync/restore' &&
        body &&
        typeof body === 'object' &&
        !Array.isArray(body)
      ) {
        const snap = exportEncryptedSnapshot();
        if (snap) {
          return origJson({ ...(body as Record<string, unknown>), _syncSnapshot: snap });
        }
      }
      return origJson(body);
    }) as typeof res.json;

    next();
  });

  app.post('/api/sync/restore', (req: Request, res: Response) => {
    const snapshot = req.body?.snapshot;
    if (typeof snapshot !== 'string' || !snapshot) {
      res.status(400).json({ error: 'Encrypted snapshot token is required.' });
      return;
    }
    try {
      const result = importEncryptedSnapshot(snapshot);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid snapshot.' });
    }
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
