import type { NextFunction, Request, Response } from 'express';

/** Fixed one-minute window per client IP. In memory: enough for one instance, and nothing to run. */
export function rateLimit(perMinute: number) {
  let hits = new Map<string, number>();
  setInterval(() => { hits = new Map(); }, 60_000).unref();
  return (req: Request, res: Response, next: NextFunction) => {
    // Genie calling /mcp in this process. Shown as ::ffff:127.0.0.1 on a dual-stack socket. Proxied traffic always has the header.
    const local = /^(::1|(::ffff:)?127\.0\.0\.1)$/.test(req.socket.remoteAddress ?? '') && !req.get('x-forwarded-for');
    const key = req.ip ?? 'unknown';
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    if (n > perMinute && !local) {
      return void res.status(429).set('Retry-After', '60').json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again in a minute.' } });
    }
    next();
  };
}
