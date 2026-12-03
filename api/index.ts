import type { IncomingMessage, ServerResponse } from 'node:http';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.url && !req.url.startsWith('/api')) {
    req.url = req.url === '/' ? '/api' : `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
  }

  try {
    const bodyDesc = Object.getOwnPropertyDescriptor(req, 'body');
    if (bodyDesc && bodyDesc.configurable) {
      let existingBody: unknown;
      try {
        existingBody = (req as IncomingMessage & { body?: unknown }).body;
      } catch {
        existingBody = undefined;
      }
      Object.defineProperty(req, 'body', {
        value: existingBody,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      if (existingBody !== undefined) {
        (req as IncomingMessage & { _body?: boolean })._body = true;
      }
    }

    const { getApiApp } = await import('../server/app');
    const app = await getApiApp();
    return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
  } catch (err) {
    console.error('Vercel API initialization error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : 'Server initialization failed.',
        })
      );
    }
  }
}
