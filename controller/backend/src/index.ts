// src/index.ts -intercom controller bootstrap (mirrors Walk the Nxt Floor)
import express from 'express';
import http from 'http';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { requireAppRequestHeader } from './middleware/appRequest';
import { modelLinkProblem } from './modelLinks';

import config from './config';
import { pool } from './db/pool';
import { runMigrations } from './db/migrate';
import { seedDefaultAdmin } from './services/userService';
import { sealLegacySecrets } from './services/secretBox';
import { seedDemoData } from './services/demoSeedService';
import { startHealthScheduler } from './services/endpointHealthService';
import { errorHandler } from './middleware/errorHandler';

import authRoutes from './routes/auth';
import endpointRoutes from './routes/endpoints';
import groupRoutes from './routes/groups';
import intercomRoutes from './routes/intercom';
import directoryUserRoutes from './routes/directoryUsers';
import intercomClientRoutes from './routes/intercomClient';
import liveRoutes from './routes/live';
import conversationRoutes from './routes/conversations';
import systemRoutes from './routes/system';
import adminRoutes from './routes/admin';
import settingsRoutes from './routes/settings';
import controlRoutes from './routes/control';
import controlClientRoutes from './routes/controlClients';
import { startRetention } from './services/retentionService';
import { startSummaries } from './services/summaryService';

async function main() {
  const modelProblem = modelLinkProblem('OLLAMA_URL', process.env.OLLAMA_URL || 'http://host.containers.internal:11434');
  if (modelProblem) throw new Error(modelProblem);
  console.log('[startup] Waiting for PostgreSQL...');
  for (let i = 0; i < 30; i++) {
    try { await pool.query('SELECT 1'); break; }
    catch { if (i === 29) throw new Error('PostgreSQL not available'); await new Promise(r => setTimeout(r, 1000)); }
  }
  console.log('[startup] PostgreSQL ready');

  await runMigrations();
  await seedDefaultAdmin();
  await sealLegacySecrets();
  await seedDemoData();

  const app = express();
  // #66: nginx is the only hop in front of the API and adds the real client
  // address to X-Forwarded-For. Trust that one hop, so req.ip (used by the
  // login throttle) is the client, not nginx.
  app.set('trust proxy', 1);
  const server = http.createServer(app);
  // CORS only for an explicitly named origin; '*' with credentials would
  // let any website the user visits call the API with their session.
  if (config.corsOrigin && config.corsOrigin !== '*') {
    app.use(cors({ origin: config.corsOrigin.split(',').map((o) => o.trim()), credentials: true }));
  } else if (config.corsOrigin === '*') {
    console.warn('[startup] CORS_ORIGIN=* ignored: the API is same-origin through nginx; name an origin if you need CORS');
  }
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(requireAppRequestHeader);

  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/endpoints', endpointRoutes);
  app.use('/api/v1/groups', groupRoutes);
  app.use('/api/v1/intercom', intercomRoutes);
  app.use('/api/v1/directory-users', directoryUserRoutes);
  app.use('/api/v1/intercom-client', intercomClientRoutes);
  app.use('/api/v1/live', liveRoutes);
  app.use('/api/v1/conversations', conversationRoutes);
  app.use('/api/v1/system', systemRoutes);
  app.use('/api/v1/admin', adminRoutes);
  app.use('/api/v1/settings', settingsRoutes);
  // Issue #8: a separate prefix with its own bearer auth. None of the
  // console's cookie/JWT middleware is applied here, and control tokens have
  // no meaning on /api/v1.
  app.use('/api/control/v1', controlRoutes);
  app.use('/api/v1/admin/control-clients', controlClientRoutes);

  app.get('/health', (_req, res) => res.json({ status: 'ok', version: '0.1.0' }));

  app.use(errorHandler);

  startHealthScheduler();
  startRetention();
  startSummaries();

  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${signal} -closing...`);
    server.close();
    await pool.end().catch(() => {});
    process.exit(0);
  }
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT',  () => void shutdown('SIGINT'));

  server.listen(config.port, () => {
    console.log(`[startup] Intercom controller listening on :${config.port}`);
    console.log(`[startup] Admin: ${config.adminEmail}`);
  });
}

main().catch(err => { console.error('[startup] Fatal:', err); process.exit(1); });
