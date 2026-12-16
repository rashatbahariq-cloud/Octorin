import { buildApp } from './app.js';
import { config } from './config.js';
import { startWeeklyScheduler } from './jobs/weekly.js';

const app = await buildApp();
app.listen({ port: config.port, host: '0.0.0.0' }).catch((e) => { app.log.error(e); process.exit(1); });
startWeeklyScheduler((m) => app.log.warn(m));
