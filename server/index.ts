import { serve } from 'bun';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { handleApiRequest } from './app.js';

const PORT = process.env.NODE_ENV === 'test' ? 0 : Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const VITE_DEV_SERVER = 'http://localhost:5173';
const DIST_ROOT = resolve(import.meta.dir, '../dist');

const server = serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname.startsWith('/api/')) {
      return await handleApiRequest(req);
    }

    if (!IS_PROD) {
      try {
        const targetUrl = new URL(url.pathname + url.search, VITE_DEV_SERVER);
        const reqHeaders = new Headers(req.headers);
        reqHeaders.set('host', targetUrl.host);

        return await fetch(targetUrl.toString(), {
          method: req.method,
          headers: reqHeaders,
          body: req.body,
          signal: AbortSignal.timeout(600),
        });
      } catch {
        // Vite dev server not running: fall back to dist/
      }
    }

    const relativePath = url.pathname.replace(/^\/+/, '');
    const candidatePath = resolve(DIST_ROOT, relativePath);
    if (
      (candidatePath === DIST_ROOT || candidatePath.startsWith(DIST_ROOT + sep)) &&
      existsSync(candidatePath) &&
      !(await Bun.file(candidatePath).stat())?.isDirectory()
    ) {
      const res = new Response(Bun.file(candidatePath));
      if (url.pathname.startsWith('/assets/')) {
        res.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      }
      return res;
    }

    const indexPath = join(DIST_ROOT, 'index.html');
    if (existsSync(indexPath)) {
      return new Response(Bun.file(indexPath), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    return new Response('Not Found. Please run `bun run build`.', { status: 404 });
  },
});

console.log(`⚡ Bun Portfolio Server running at http://localhost:${server.port} [${process.env.NODE_ENV || 'development'}]`);

export { server };
