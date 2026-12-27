import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import mongoose from 'mongoose';
import { auth, users } from './routes/people.js';
import { leads } from './routes/leads.js';
import { bell, targets, tasks, today } from './routes/work.js';
import { reports } from './routes/reports.js';
import { inbound, settings, system, views } from './routes/admin.js';
import { automations } from './routes/automations.js';
import { journeys, unsubscribe } from './routes/journeys.js';
import { messages, templates } from './routes/messages.js';
import { campaigns } from './routes/campaigns.js';
import { otp } from './routes/otp.js';
import { track } from './routes/track.js';
import { webhooks } from './routes/webhooks.js';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'client', 'dist');

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    next();
  });
  app.use(compression());

  // Before the rest: our websites call the first from their own addresses, and Meta's signature is over the raw body.
  app.use(['/api/otp', '/api/track', '/api/webhooks'], (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use('/api/otp', otp);
  app.use('/api/track', track);
  app.use('/api/webhooks', webhooks);

  const origins = new Set(`${process.env.CRM_APP_URL || ''},http://localhost:5175`.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean));
  app.use('/api', cors({ origin: (o, cb) => cb(null, !o || origins.has(o)), maxAge: 86400 }));
  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use('/api', express.json({ limit: '3mb' }));

  app.get('/health', (_req, res) => {
    const up = mongoose.connection.readyState === 1;
    res.status(up ? 200 : 503).json({ ok: up });
  });

  app.use('/api/auth', auth);
  app.use('/api/users', users);
  app.use('/api/leads', leads);
  app.use('/api/tasks', tasks);
  app.use('/api/today', today);
  app.use('/api/bell', bell);
  app.use('/api/targets', targets);
  app.use('/api/reports', reports);
  app.use('/api/settings', settings);
  app.use('/api/views', views);
  app.use('/api/automations', automations);
  app.use('/api/journeys', journeys);
  app.use('/api/messages', messages);
  app.use('/api/templates', templates);
  app.use('/api/campaigns', campaigns);
  app.use('/api/unsubscribe', unsubscribe);
  app.use('/api/system', system);
  app.use('/api/inbound', inbound);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

  // The screens, when they have been built, are served from the same address.
  if (fs.existsSync(path.join(DIST, 'index.html'))) {
    app.use('/assets', express.static(path.join(DIST, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(DIST, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(path.join(DIST, 'index.html'));
    });
  }

  // Express 5 sends every rejected handler here, so this is the one place an error is answered.
  app.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(`[error] ${req.method} ${req.originalUrl.split('?')[0].replace(/(\/inbound\/).+/, '$1…')}`, err.stack);
    if (res.headersSent) return res.end();
    return res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again.' : err.message, ...(err.extra || {}) });
  });
  return app;
}
