import crypto from 'node:crypto';
import express, { Router } from 'express';
import { fromMeta } from '../lib/inbox.js';
import { fail } from '../lib/util.js';

const env = (k) => String(process.env[k] || '').trim();
const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/** Where Meta tells us about WhatsApp replies, deliveries and lead forms. */
export const webhooks = Router();

// Once, when the address is saved in Meta's settings.
webhooks.get('/meta', (req, res) => {
  const token = env('META_VERIFY_TOKEN');
  if (!token || !same(req.query['hub.verify_token'], token)) throw fail(403, 'Not allowed.');
  res.type('text').send(String(req.query['hub.challenge'] || ''));
});

webhooks.post('/meta', express.raw({ type: () => true, limit: '3mb' }), async (req, res) => {
  const key = env('META_APP_SECRET');
  const right = `sha256=${crypto.createHmac('sha256', key).update(req.body).digest('hex')}`;
  if (!key || !same(req.get('x-hub-signature-256') || '', right)) throw fail(403, 'Not allowed.');
  let body;
  try { body = JSON.parse(req.body.toString('utf8')); } catch { throw fail(400, 'Not readable.'); }
  await fromMeta(body); // an error answers 500, and Meta sends it again later
  res.json({ ok: true });
});
