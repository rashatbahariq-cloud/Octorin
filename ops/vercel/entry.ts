// Serverless entry for the free demo deployment (Vercel). The same Fastify app as the normal server; no long-running jobs here.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from '../../backend/src/app.js';

let ready: ReturnType<typeof boot> | undefined;
async function boot() {
  const app = await buildApp({ logger: false });
  await app.ready();
  return app;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  ready ??= boot();
  const app = await ready;
  app.server.emit('request', req, res);
}
