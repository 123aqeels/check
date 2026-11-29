import type { IncomingMessage, ServerResponse } from 'node:http';
import { getApiApp } from '../server/app';

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.url && !req.url.startsWith('/api')) {
    req.url = req.url === '/' ? '/api' : `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
  }

  try {
    const app = getApiApp();
    return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
  } catch (err) {
    console.error('Vercel API initialization error:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Server initialization failed.',
      })
    );
  }
}
