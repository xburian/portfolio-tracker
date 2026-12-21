import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApiRequest } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';
const DIST_ROOT = resolve(__dirname, '../dist');
const MAX_REQUEST_BYTES = 10 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

function getHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_REQUEST_BYTES) {
        rejectBody(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const method = (req.method || 'GET').toUpperCase();
  const forwardedProto = getHeaderValue(req.headers['x-forwarded-proto']);
  const proto = forwardedProto ? forwardedProto.split(',')[0].trim() : 'http';
  const forwardedHost = getHeaderValue(req.headers['x-forwarded-host']);
  const host = forwardedHost?.split(',')[0].trim() || getHeaderValue(req.headers.host) || `localhost:${PORT}`;
  const url = `${proto}://${host}${req.url || '/'}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, value);
    }
  }

  let body: BodyInit | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const buffer = await readRequestBody(req);
    body = buffer.length > 0 ? new Uint8Array(buffer) : undefined;
  }

  return new Request(url, { method, headers, body });
}

async function sendWebResponse(webRes: Response, res: ServerResponse): Promise<void> {
  res.statusCode = webRes.status;

  const setCookies =
    typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
  if (setCookies.length > 0) {
    res.setHeader('Set-Cookie', setCookies);
  }

  webRes.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    res.setHeader(key, value);
  });

  if (!webRes.body) {
    res.end();
    return;
  }

  const arrayBuffer = await webRes.arrayBuffer();
  res.end(Buffer.from(arrayBuffer));
}

function serveStaticFile(pathname: string, res: ServerResponse): boolean {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Malformed URL encoding' }));
    return true;
  }
  const safeRelative = decodedPath.replace(/^\/+/, '');
  const candidatePath = resolve(DIST_ROOT, safeRelative);

  if (
    (candidatePath === DIST_ROOT || candidatePath.startsWith(DIST_ROOT + sep)) &&
    existsSync(candidatePath)
  ) {
    const stat = statSync(candidatePath);
    if (stat.isFile()) {
      const ext = extname(candidatePath).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
      if (pathname.startsWith('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
      createReadStream(candidatePath).pipe(res);
      return true;
    }
  }

  const indexPath = join(DIST_ROOT, 'index.html');
  if (existsSync(indexPath)) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    createReadStream(indexPath).pipe(res);
    return true;
  }

  return false;
}

async function startServer(): Promise<void> {
  let viteMiddlewares: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | null =
    null;

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    viteMiddlewares = vite.middlewares;
  }

  const server = createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      const pathname = rawUrl.split('?')[0];

      if (pathname.startsWith('/api/')) {
        const webReq = await toWebRequest(req);
        const webRes = await handleApiRequest(webReq);
        await sendWebResponse(webRes, res);
        return;
      }

      if (viteMiddlewares) {
        viteMiddlewares(req, res, () => {
          res.statusCode = 404;
          res.end('Not Found');
        });
        return;
      }

      if (serveStaticFile(pathname, res)) {
        return;
      }

      res.statusCode = 404;
      res.end('Not Found. Please run `npm run build`.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal server error';
      console.error('[server] Request error:', message);
      if (!res.headersSent) {
        const status = message === 'Payload too large' ? 413 : 500;
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: status === 413 ? 'Payload too large' : 'Internal server error' }));
      } else {
        res.end();
      }
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(
      `Portfolio Server running at http://${HOST}:${PORT} [${process.env.NODE_ENV || 'development'}]`
    );
  });
}

startServer().catch((err) => {
  console.error('[server] Failed to start:', err);
  process.exit(1);
});
