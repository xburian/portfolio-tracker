import { handleApiRequest } from '../server/app.js';

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const forwardedPath = url.searchParams.get('__path');
      let pathnameOverride: string | undefined;
      if (forwardedPath !== null && (url.pathname === '/api/index' || url.pathname === '/api')) {
        pathnameOverride = `/api/${forwardedPath.replace(/^\/+/, '')}`;
      }
      return await handleApiRequest(request, { pathnameOverride });
    } catch (err) {
      console.error('[api/index] Unhandled error:', err);
      return Response.json({ error: 'Internal server error' }, { status: 500 });
    }
  },
};
