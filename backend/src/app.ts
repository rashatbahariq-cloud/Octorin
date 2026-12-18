import Fastify from 'fastify';
import cors from '@fastify/cors';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { config } from './config.js';
import { mapError, HttpError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { masterRoutes } from './routes/master.js';
import { purchaseRoutes } from './routes/purchases.js';
import { salesRoutes } from './routes/sales.js';
import { financeRoutes } from './routes/finance.js';
import { accountingRoutes } from './routes/accounting.js';
import { weightRoutes } from './routes/weights.js';
import { documentRoutes } from './routes/documents.js';
import { stockRoutes } from './routes/stock.js';
import { productionRoutes } from './routes/production.js';
import { instrumentRoutes } from './routes/instruments.js';
import { hrRoutes } from './routes/hr.js';
import { reportRoutes2 } from './routes/reports2.js';
import { cashRoutes } from './routes/cash.js';
import { voiceRoutes } from './routes/voice.js';
import { syncRoutes } from './routes/sync.js';
import { platformRoutes } from './routes/platform.js';
import { supportRoutes } from './routes/support.js';
import { openingRoutes } from './routes/opening.js';

export async function buildApp(opts: { logger?: boolean; rateLimitMax?: number; webAppDir?: string } = {}) {
  const app = Fastify({ logger: opts.logger ?? config.env !== 'test', trustProxy: true, bodyLimit: 2 * 1024 * 1024 });
  await app.register(helmet);
  // the browser version of the factory app (Flutter web) is served by the API itself: same origin, so no CORS and the session cookie-less tokens never cross sites
  const webDir = opts.webAppDir ?? config.webAppDir;
  if (webDir) {
    await app.register(fastifyStatic, { root: path.resolve(webDir), prefix: '/app/', wildcard: false, setHeaders: (res, p) => { if (/(index\.html|flutter_service_worker\.js|manifest\.json|version\.json)$/.test(p)) res.header('cache-control', 'no-cache'); } });
    app.get('/app', (_req, reply) => reply.redirect('/app/'));
    app.get('/', (_req, reply) => reply.redirect('/app/'));          // the bare address opens the app
    // CanvasKit needs WebAssembly and the bootstrap script is inline; everything else stays same-origin
    app.addHook('onSend', async (req, reply) => {
      if (req.url.startsWith('/app')) reply.header('content-security-policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    });
  }
  await app.register(cors, { origin: config.corsOrigins.length ? config.corsOrigins : false });
  await app.register(rateLimit, { max: opts.rateLimitMax ?? 600, timeWindow: '1 minute' });

  app.setErrorHandler((err, req, reply) => {
    const e = err as any;
    if (e?.statusCode === 429) return reply.code(429).send({ error: { code: 'rate_limited', message: 'طلبات كثيرة. حاول بعد قليل' } });
    // framework-level client errors (malformed/empty JSON body, payload too large, unsupported media type) are the caller's fault, not a 500
    if (typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500 && typeof e?.code === 'string' && e.code.startsWith('FST_ERR')) {
      return reply.code(e.statusCode).send({ error: { code: e.statusCode === 413 ? 'payload_too_large' : 'bad_request', message: e.statusCode === 413 ? 'حجم الطلب أكبر من المسموح' : 'طلب غير صالح', requestId: req.id } });
    }
    const he = mapError(err);
    if (he.status >= 500) req.log.error({ err }, 'unhandled error'); // never swallowed
    else if (!(err instanceof HttpError) && e?.code) req.log.warn({ code: e.code, constraint: e.constraint }, 'db error mapped');
    reply.code(he.status).send({ error: { code: he.code, message: he.message, details: he.details, requestId: req.id } });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'المسار غير موجود' } }));

  app.get('/healthz', async () => ({ status: 'ok' }));
  authRoutes(app);
  userRoutes(app);
  masterRoutes(app);
  purchaseRoutes(app);
  salesRoutes(app);
  financeRoutes(app);
  accountingRoutes(app);
  weightRoutes(app);
  documentRoutes(app);
  stockRoutes(app);
  productionRoutes(app);
  cashRoutes(app);
  instrumentRoutes(app);
  hrRoutes(app);
  reportRoutes2(app);
  voiceRoutes(app);
  syncRoutes(app);
  openingRoutes(app);
  platformRoutes(app);
  supportRoutes(app);
  return app;
}
