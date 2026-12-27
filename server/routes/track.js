import express, { Router } from 'express';
import cors from 'cors';
import { Visitor } from '../lib/models.js';
import { str } from '../lib/util.js';

/**
 * Which pages people opened on our own websites, in place of Amplifeed's
 * tracker. It keeps no name, address or device: only a random id for the
 * browser, which a form sends along when it is filled in.
 */
export const track = Router();
const sites = () => (process.env.OTP_SITES || 'https://menler.in,https://www.menler.in,https://skeoai.com,https://www.skeoai.com').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
track.use(cors({ origin: (o, cb) => cb(null, !!o && sites().includes(o)), methods: ['GET', 'POST'], maxAge: 86400 }));

const KEEP = 40; // pages kept for one browser
const PER_MINUTE = 60;
let minute = 0;
const seen = new Map();
/** Counted in memory: a restart forgets it, which is fine for page views. */
function tooMany(ip) {
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute) { minute = now; seen.clear(); }
  const n = (seen.get(ip) || 0) + 1;
  seen.set(ip, n);
  return n > PER_MINUTE;
}

track.post('/', express.json({ limit: '4kb', type: () => true }), async (req, res) => {
  res.status(204).end(); // nobody waits for this, and there is nothing to tell them
  const b = req.body || {};
  const id = str(b.id, 60);
  if (!sites().includes(req.get('origin')) || !/^[\w-]{16,60}$/.test(id) || tooMany(req.ip)) return;
  const path = str(b.path, 200);
  if (!path.startsWith('/') || /^\/admin\b/.test(path)) return;
  try {
    if (b.read === true) {
      await Visitor.updateOne({ _id: id, 'pages.path': path }, { $set: { 'pages.$[p].read': true } }, { arrayFilters: [{ 'p.path': path }] });
      return;
    }
    const at = new Date();
    const from = Object.fromEntries(['referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'ad'].map((k) => [k, str(b[k], 200)]).filter(([, v]) => v));
    await Visitor.updateOne({ _id: id }, {
      $setOnInsert: { firstAt: at, site: req.get('origin'), from: { page: path, ...from } },
      $set: { lastAt: at }, $inc: { views: 1 }, $push: { pages: { $each: [{ at, path, title: str(b.title, 160), read: false }], $slice: -KEEP } },
    }, { upsert: true });
  } catch (err) { if (err.code !== 11000) console.error('[track]', err.message); }
});

/** Runs on the website. It follows page changes that do not reload, and never gets in the way of the page. */
function tracker() {
  if (window.MenlerVisitor) return;
  const to = new URL('.', document.currentScript.src).href.replace(/\/$/, '');
  const KEY = 'menler_visitor';
  let id = '';
  try { id = localStorage.getItem(KEY) || ''; } catch { /* private window */ }
  if (!/^[\w-]{16,60}$/.test(id)) {
    id = window.crypto?.randomUUID?.() || Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10).padEnd(8, '0')).join('');
    try { localStorage.setItem(KEY, id); } catch { /* it lasts for this page only */ }
  }
  window.MenlerVisitor = id;
  // Plain text, so the browser does not have to ask permission first.
  const send = (body) => { try { fetch(to, { method: 'POST', body: JSON.stringify({ id, ...body }), keepalive: true, credentials: 'omit' }).catch(() => {}); } catch { /* never mind */ } };
  let path = ''; let read = false; let timer;
  const mark = () => { if (!read) { read = true; send({ path, read: true }); } };
  const view = () => {
    if (location.pathname === path) return;
    const first = !path;
    path = location.pathname; read = false;
    clearTimeout(timer); timer = setTimeout(mark, 30000);
    const q = new URLSearchParams(location.search);
    const from = first ? { referrer: document.referrer && new URL(document.referrer).host !== location.host ? document.referrer : '', utm_source: q.get('utm_source') || '', utm_medium: q.get('utm_medium') || '', utm_campaign: q.get('utm_campaign') || '', ad: q.has('gclid') ? 'google' : q.has('fbclid') ? 'facebook' : '' } : {};
    const at = path;
    // The page's own title is set a moment after it opens.
    setTimeout(() => send({ path: at, title: document.title, ...from }), 1000);
  };
  window.addEventListener('scroll', () => { const h = document.documentElement.scrollHeight; if (window.scrollY > 200 && (window.scrollY + window.innerHeight) / h > 0.6) mark(); }, { passive: true });
  for (const k of ['pushState', 'replaceState']) { const was = history[k]; history[k] = function change(...a) { const r = was.apply(this, a); view(); return r; }; }
  window.addEventListener('popstate', view);
  view();
}
const SCRIPT = `(${tracker})();`;
track.get('/visit.js', (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=3600'); res.type('js').send(SCRIPT); });
