import crypto from 'node:crypto';
import express, { Router } from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import { Otp } from '../lib/models.js';
import { connected, sendEmail, sendSmsCode, sendWhatsApp, waNumber } from '../lib/channels.js';
import { emailHtml } from '../lib/journeys.js';
import { secret } from '../lib/auth.js';
import { DAY, emailKey, fail, str } from '../lib/util.js';

/**
 * One-time codes for the forms on our own websites, in place of Amplifeed's.
 * A phone number gets its code by text, or on WhatsApp where a text cannot go
 * (outside India, or before SMS is set up). An email address gets it by email.
 */
export const otp = Router();
const env = (k, or = '') => String(process.env[k] || or).trim();
const MIN = 60_000;
const LIVE = 10 * MIN;

const sites = () => env('OTP_SITES', 'https://menler.in,https://www.menler.in,https://skeoai.com,https://www.skeoai.com').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
otp.use(cors({ origin: (o, cb) => cb(null, !!o && sites().includes(o)), methods: ['GET', 'POST'], maxAge: 86400 }));
otp.use(express.json({ limit: '5kb' }));

const hash = (id, code) => crypto.createHmac('sha256', secret()).update(`otp:${id}:${code}`).digest('hex');
const onWhatsApp = () => connected().whatsapp && !!env('WHATSAPP_OTP_TEMPLATE');
/** The ways a code can reach this number, best first. */
const waysTo = (phone) => [connected().sms && phone.startsWith('91') && phone.length === 12 && 'sms', onWhatsApp() && 'whatsapp'].filter(Boolean);

otp.post('/send', async (req, res) => {
  const given = str(req.body?.identifier, 200);
  const email = emailKey(given);
  const phone = email ? '' : waNumber(given);
  if (!email && !phone) throw fail(400, 'That phone number or email is not valid.');
  const ways = email ? [connected().email && 'email'].filter(Boolean) : waysTo(phone);
  if (!ways.length) throw fail(503, email ? 'Codes by email are not available right now.' : 'Codes to this number are not available right now. Use your email instead.');
  const to = email || phone;
  const ago = (t) => ({ $gte: new Date(Date.now() - t) });
  const [last, hour, fromHere, today] = await Promise.all([
    Otp.findOne({ to, at: ago(MIN / 2) }).lean(), Otp.countDocuments({ to, at: ago(60 * MIN) }), Otp.countDocuments({ ip: req.ip, at: ago(60 * MIN) }), Otp.countDocuments({ at: ago(DAY) }),
  ]);
  if (last) throw fail(429, 'Wait half a minute before asking for another code.', { code: 'RESEND_TOO_SOON' });
  if (hour >= 5 || fromHere >= 20) throw fail(429, 'Too many codes asked for. Try again in an hour.');
  if (today >= (Number(env('OTP_DAILY_MAX')) || 2000)) { console.error('[otp] the daily limit has been reached'); throw fail(503, 'Codes are not available right now. Please try again later.'); }

  const id = crypto.randomBytes(18).toString('base64url');
  const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
  await Otp.create({ _id: id, to, channel: ways[0], hash: hash(id, code), ip: req.ip });
  let channel = ways[0];
  const send = async (way) => {
    if (way === 'email') await sendEmail({ to, subject: `${code} is your verification code`, html: emailHtml({ body: `Your verification code is ${code}\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email.` }), text: `Your verification code is ${code}. It works for 10 minutes.` });
    else if (way === 'sms') await sendSmsCode({ to, code });
    // Meta's code templates have the code twice: in the words, and behind the "copy" button.
    else await sendWhatsApp({ to, template: env('WHATSAPP_OTP_TEMPLATE'), lang: env('WHATSAPP_OTP_LANG', 'en'), params: [code], buttonValue: code });
  };
  try {
    await send(channel).catch(async (err) => {
      if (!ways[1]) throw err;
      console.error('[otp] text not sent, using WhatsApp:', err.message);
      [, channel] = ways;
      await send(channel);
    });
  } catch (err) {
    console.error('[otp] not sent:', err.message);
    throw fail(502, email ? 'We could not send the code. Check the email address and try again.' : 'We could not send the code. Use your email instead.');
  }
  await Otp.updateOne({ _id: id }, { $set: { sent: true, channel } });
  res.json({ id, channel, seconds: LIVE / 1000 });
});

otp.post('/check', async (req, res) => {
  const id = str(req.body?.id, 40);
  const code = str(req.body?.code, 10).replace(/\D/g, '');
  // The try is counted before the code is looked at, so guesses made all at once are still only five.
  const row = await Otp.findOneAndUpdate({ _id: id, used: false, tries: { $lt: 5 }, at: { $gte: new Date(Date.now() - LIVE) } }, { $inc: { tries: 1 } }).lean();
  if (!row) throw fail(400, 'This code has run out. Ask for a new one.', { code: 'EXPIRED' });
  const a = Buffer.from(hash(id, code)); const b = Buffer.from(row.hash);
  if (!crypto.timingSafeEqual(a, b)) throw fail(400, 'That code is not right.', { code: 'WRONG' });
  if (!(await Otp.updateOne({ _id: id, used: false }, { $set: { used: true } })).modifiedCount) throw fail(400, 'This code has already been used.');
  res.json({ token: jwt.sign({ to: row.to, channel: row.channel, app: 'otp' }, secret(), { expiresIn: '1h', jwtid: id }) });
});

/** For our websites' servers: is this token real, and for whom? */
otp.post('/confirm', (req, res) => {
  let claims = null;
  try { claims = jwt.verify(str(req.body?.token, 2000), secret()); } catch { /* answered below */ }
  if (claims?.app !== 'otp') throw fail(400, 'Not verified.');
  res.json({ ok: true, to: claims.to, channel: claims.channel });
});

/**
 * The window that asks for the code. It answers to the same names as the one
 * from Amplifeed, so a website changes to it by changing one address.
 */
function widget() {
  const base = new URL('.', document.currentScript.src).href;
  const ask = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Please try again.'), { code: d.code });
    return d;
  };
  let close = () => {};
  let latest = '';
  const open = ({ identifier, channel, success = () => {}, failure = () => {} }) => {
    close();
    const host = document.createElement('div');
    host.id = 'amplifeed-otp-host';
    const root = host.attachShadow({ mode: 'open' });
    const mail = String(identifier).includes('@');
    root.innerHTML = `<style>
      :host{all:initial} *{box-sizing:border-box;font-family:'DM Sans',system-ui,-apple-system,'Segoe UI',sans-serif}
      .back{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:16px;background:rgba(20,18,48,.55)}
      .box{position:relative;width:100%;max-width:380px;padding:28px 24px;border-radius:16px;background:#fff;color:#1f2430;box-shadow:0 24px 60px rgba(20,18,48,.3)}
      h2{margin:0 32px 6px 0;font-size:20px;line-height:1.3} p{margin:0 0 18px;font-size:14px;line-height:1.5;color:#5b5f6b;overflow-wrap:anywhere}
      input{width:100%;height:54px;border:1.5px solid #cfcde0;border-radius:10px;background:#fff;color:#1f2430;font-size:24px;font-weight:600;letter-spacing:.35em;text-align:center}
      input:focus{outline:3px solid rgba(83,74,183,.25);border-color:#534ab7}
      .btn{width:100%;height:48px;margin-top:14px;border:0;border-radius:10px;background:#534ab7;color:#fff;font-size:16px;font-weight:700;cursor:pointer} .btn:disabled{opacity:.6;cursor:default}
      .close{position:absolute;top:14px;right:14px;width:40px;height:40px;border:0;border-radius:50%;background:none;color:#5b5f6b;font-size:22px;cursor:pointer}
      .row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 16px;margin-top:12px} .again,.link{min-height:36px;padding:4px 0;border:0;background:none;color:#534ab7;font-size:14px;font-weight:600;cursor:pointer} .again:disabled{color:#6b6f7b;cursor:default}
      .say{min-height:20px;margin:10px 0 0;font-size:14px;color:#b42318}
      button:focus-visible{outline:3px solid rgba(83,74,183,.45);outline-offset:2px}
    </style><div class="back"><div class="box" role="dialog" aria-modal="true" aria-labelledby="t"><button class="close" type="button" aria-label="Close">&times;</button>
      <h2 id="t">Enter your code</h2><p class="to"></p><form><input inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="6-digit code" /><p class="say" role="alert"></p><button class="btn" type="submit">Verify</button></form>
      <div class="row"><button class="again" type="button" disabled></button>${mail ? '' : '<button class="link" type="button">Use email instead</button>'}</div></div></div>`;
    const $ = (s) => root.querySelector(s);
    const before = document.activeElement;
    let id = ''; let timer; let over = false;
    const end = (fn, v) => { if (over) return; over = true; clearInterval(timer); host.remove(); before?.focus?.(); fn(v); };
    close = () => end(failure, { message: 'You closed the window before entering the code.', code: 'CLOSED' });
    const say = (t = '') => { $('.say').textContent = t; };
    const count = (n) => {
      const b = $('.again'); clearInterval(timer);
      const draw = () => { b.disabled = n > 0; b.textContent = n > 0 ? `Send again in ${n}s` : 'Send again'; };
      draw(); timer = setInterval(() => { n -= 1; draw(); if (n <= 0) clearInterval(timer); }, 1000);
    };
    const send = async () => {
      say(); $('.to').textContent = `Sending a code to ${identifier}…`; count(30);
      try {
        const r = await ask('send', { identifier, channel });
        id = r.id; latest = id;
        $('.to').textContent = `We sent a 6-digit code to ${mail ? identifier : `+${String(identifier).replace(/^\+/, '')}${r.channel === 'whatsapp' ? ' on WhatsApp' : ''}`}.`;
      } catch (err) { $('.to').textContent = 'The code was not sent.'; say(err.message); if (err.code !== 'RESEND_TOO_SOON') count(0); }
    };
    const check = async () => {
      const code = $('input').value.replace(/\D/g, '');
      if (code.length !== 6) { say('Type all 6 digits.'); return; }
      if (!id || $('.btn').disabled) return;
      $('.btn').disabled = true; say();
      try { const r = await ask('check', { id, code }); end(success, { message: r.token }); } catch (err) { say(err.message); $('input').select(); } finally { if (!over) $('.btn').disabled = false; }
    };
    $('form').addEventListener('submit', (e) => { e.preventDefault(); check(); });
    $('input').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); if (e.target.value.length === 6) check(); });
    // The website presses this itself when it is about to open the window again for another address: that is not somebody giving up.
    $('.close').addEventListener('click', (e) => { if (e.isTrusted) close(); else end(() => {}); });
    $('.again').addEventListener('click', send);
    $('.link')?.addEventListener('click', () => say('Close this window and choose email in the form.'));
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key !== 'Tab') return;
      const all = [...root.querySelectorAll('button,input')].filter((b) => !b.disabled);
      const at = all.indexOf(root.activeElement);
      if (e.shiftKey ? at <= 0 : at === all.length - 1) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    });
    document.body.appendChild(host);
    $('input').focus();
    send();
  };
  window.initSendOTP = open;
  window.initSendOtp = open;
  window.__AmplifeedOtp = { getSdk: () => ({ getLatestReqId: () => latest }), closeModal: () => close() };
}
const SCRIPT = `(${widget})();`;
otp.get('/widget.js', (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=300'); res.type('js').send(SCRIPT); });
