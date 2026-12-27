// The ways a message leaves the CRM. Each is off until its keys are set on the
// server, and uses the same names as the website, so the same values work here.
// All are plain HTTPS: Render blocks ordinary mail ports.
const env = (k) => String(process.env[k] || '').trim();

const mailVia = () => (env('ZEPTOMAIL_TOKEN') ? 'zepto' : env('BREVO_API_KEY') ? 'brevo' : env('RESEND_API_KEY') ? 'resend' : '');
// ZeptoMail closes accounts that send promotions, so a campaign never goes through it.
const bulkVia = () => (env('BREVO_API_KEY') ? 'brevo' : env('RESEND_API_KEY') ? 'resend' : '');
export const connected = () => {
  const whatsapp = !!(env('WHATSAPP_TOKEN') && env('WHATSAPP_PHONE_NUMBER_ID'));
  return {
    email: !!mailVia(),
    bulkEmail: !!bulkVia(),
    whatsapp,
    sms: !!(env('MSG91_AUTH_KEY') && env('MSG91_OTP_TEMPLATE')),
    replies: whatsapp && !!(env('META_APP_SECRET') && env('META_VERIFY_TOKEN')),
    templates: !!(env('WHATSAPP_TOKEN') && env('WHATSAPP_ACCOUNT_ID')),
    leadForms: !!(env('META_PAGE_TOKEN') && env('META_APP_SECRET') && env('META_VERIFY_TOKEN')),
    zoom: !!(env('ZOOM_ACCOUNT_ID') && env('ZOOM_CLIENT_ID') && env('ZOOM_CLIENT_SECRET')),
  };
};

/** `retry`: it certainly did not go out, so trying again cannot send it twice. */
export const problem = (message, retry = false, code = 0) => Object.assign(new Error(message), { retry, code });

async function ask(url, headers, body, method = 'POST') {
  let res;
  try {
    res = await fetch(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Accept: 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    // Never reached them: safe to try again. Anything else (a timeout) may have gone through.
    const never = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.cause?.code);
    throw problem(never ? 'Could not reach the service' : 'No answer from the service, so it may or may not have gone out', never);
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const code = Number(data.error?.code) || res.status;
  const said = data.error?.error_data?.details || data.error?.message || data.message || data.error?.details?.[0]?.message || `error ${res.status}`;
  throw problem(String(said).slice(0, 200), res.status === 429 || res.status === 503 || [130429, 131056].includes(code), code);
}

/* ── Email ──────────────────────────────────────────────────────────────── */

function sender() {
  const from = env('MAIL_FROM') || 'Menler <no-reply@menler.in>';
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  return m ? { name: m[1], email: m[2].trim(), full: from } : { name: 'Menler', email: from, full: from };
}

export async function sendEmail({ to, subject, html, text, unsubscribe, bulk = false }) {
  const from = sender();
  const reply = env('MAIL_REPLY_TO');
  const headers = unsubscribe ? { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {};
  const via = bulk ? bulkVia() : mailVia();
  if (via === 'zepto') {
    const token = env('ZEPTOMAIL_TOKEN');
    const r = await ask(env('ZEPTOMAIL_API_URL') || 'https://api.zeptomail.in/v1.1/email', { Authorization: token.startsWith('Zoho-enczapikey') ? token : `Zoho-enczapikey ${token}` }, {
      from: { address: from.email, name: from.name }, to: [{ email_address: { address: to } }], subject, htmlbody: html, textbody: text,
      ...(reply ? { reply_to: [{ address: reply }] } : {}), ...(unsubscribe ? { mime_headers: headers } : {}),
    });
    return r.request_id || '';
  }
  if (via === 'brevo') {
    const r = await ask('https://api.brevo.com/v3/smtp/email', { 'api-key': env('BREVO_API_KEY') }, {
      sender: { name: from.name, email: from.email }, to: [{ email: to }], subject, htmlContent: html, textContent: text, ...(reply ? { replyTo: { email: reply } } : {}), ...(unsubscribe ? { headers } : {}),
    });
    return r.messageId || '';
  }
  if (via === 'resend') {
    const r = await ask('https://api.resend.com/emails', { Authorization: `Bearer ${env('RESEND_API_KEY')}` }, { from: from.full, to: [to], subject, html, text, headers, ...(reply ? { reply_to: reply } : {}) });
    return r.id || '';
  }
  throw problem(bulk ? 'Email for campaigns is not connected' : 'Email is not connected');
}

/* ── SMS, for codes only ────────────────────────────────────────────────── */

/** A code by text, through MSG91. The template is one approved for us (DLT), with one blank. */
export async function sendSmsCode({ to, code }) {
  if (!connected().sms) throw problem('SMS is not connected');
  const r = await ask('https://control.msg91.com/api/v5/flow', { authkey: env('MSG91_AUTH_KEY') }, { template_id: env('MSG91_OTP_TEMPLATE'), short_url: '0', recipients: [{ mobiles: to, [env('MSG91_OTP_BLANK') || 'OTP']: code }] });
  // A refusal can come back as an ordinary answer that says "error" inside.
  if (r.type && r.type !== 'success') throw problem(String(r.message || 'MSG91 refused it').slice(0, 200));
  return String(r.message || '');
}

/* ── WhatsApp ───────────────────────────────────────────────────────────── */

/** Digits with a country code, which is how WhatsApp wants a number. A bare ten digits is Indian. */
export function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = `91${d}`;
  return d.length >= 11 && d.length <= 15 ? d : '';
}
const graph = (path) => `https://graph.facebook.com/${env('WHATSAPP_API_VERSION') || 'v23.0'}/${path}`;
const bearer = (key = 'WHATSAPP_TOKEN') => ({ Authorization: `Bearer ${env(key)}` });
// Meta refuses a blank with line breaks, or an empty one.
const blank = (text) => ({ type: 'text', text: String(text).replace(/\s+/g, ' ').trim() || '-' });

/**
 * Three kinds. A template Meta has approved, with its blanks filled in order:
 * the first message to anyone must be one. Within 24 hours of them writing, plain
 * words (`chat`), with up to three buttons.
 */
export async function sendWhatsApp({ to, chat, body, buttons = [], template, lang, params = [], header, headerType = 'image', buttonValue, buttonIndex = 0 }) {
  if (!connected().whatsapp) throw problem('WhatsApp is not connected');
  let content;
  if (chat && buttons.length) {
    content = { type: 'interactive', interactive: { type: 'button', body: { text: body.slice(0, 1024) }, action: { buttons: buttons.slice(0, 3).map((title, i) => ({ type: 'reply', reply: { id: `b${i}`, title: title.slice(0, 20) } })) } } };
  } else if (chat) content = { type: 'text', text: { body: body.slice(0, 4096), preview_url: true } };
  else {
    const components = [
      ...(header ? [{ type: 'header', parameters: [{ type: headerType, [headerType]: { link: header } }] }] : []),
      ...(params.length ? [{ type: 'body', parameters: params.map(blank) }] : []),
      ...(buttonValue ? [{ type: 'button', sub_type: 'url', index: String(buttonIndex), parameters: [blank(buttonValue)] }] : []),
    ];
    content = { type: 'template', template: { name: template, language: { code: lang }, ...(components.length ? { components } : {}) } };
  }
  const r = await ask(graph(`${env('WHATSAPP_PHONE_NUMBER_ID')}/messages`), bearer(), { messaging_product: 'whatsapp', to, ...content });
  return r.messages?.[0]?.id || '';
}

/** Every template on the WhatsApp account, with whether Meta has approved it. */
export async function whatsAppTemplates() {
  if (!connected().templates) throw problem('Add WHATSAPP_ACCOUNT_ID on the server first');
  const out = [];
  let url = graph(`${env('WHATSAPP_ACCOUNT_ID')}/message_templates?limit=100&fields=name,language,status,category,components`);
  while (url && out.length < 2000) {
    if (!url.startsWith('https://graph.facebook.com/')) break;
    const r = await ask(url, bearer(), null, 'GET');
    out.push(...(r.data || []));
    url = r.paging?.next;
  }
  return out;
}

/** A photo, voice note or file somebody sent us. */
export async function whatsAppMedia(id) {
  const info = await ask(graph(encodeURIComponent(id)), bearer(), null, 'GET');
  if (!/^https:\/\/[\w.-]+\.(facebook\.com|fbsbx\.com|fbcdn\.net)\//.test(info.url || '')) throw problem('WhatsApp did not give the file');
  const res = await fetch(info.url, { headers: bearer(), signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw problem('WhatsApp no longer has this file');
  return { type: String(info.mime_type || 'application/octet-stream').split(';')[0], data: Buffer.from(await res.arrayBuffer()) };
}

/** What somebody filled in on a Facebook or Instagram lead form. Meta only sends us its number. */
export const metaLead = (id) => ask(graph(`${encodeURIComponent(id)}?fields=created_time,field_data,ad_name,adset_name,campaign_name,form_id,platform`), bearer('META_PAGE_TOKEN'), null, 'GET');

/* ── Zoom ───────────────────────────────────────────────────────────────── */

let zoomToken = { value: '', until: 0 };
async function zoomAuth() {
  if (!connected().zoom) throw problem('Zoom is not connected');
  if (zoomToken.until > Date.now()) return { Authorization: `Bearer ${zoomToken.value}` };
  const basic = Buffer.from(`${env('ZOOM_CLIENT_ID')}:${env('ZOOM_CLIENT_SECRET')}`).toString('base64');
  const r = await ask(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(env('ZOOM_ACCOUNT_ID'))}`, { Authorization: `Basic ${basic}` }, null);
  zoomToken = { value: r.access_token, until: Date.now() + (Number(r.expires_in || 3600) - 120) * 1000 };
  return { Authorization: `Bearer ${zoomToken.value}` };
}
const zoomPath = (kind) => (kind === 'webinar' ? 'webinars' : 'meetings');

/** Adds someone to a Zoom meeting or webinar that has registration on, and returns the link that is only theirs. */
export async function zoomRegister({ meetingId, kind, name, email }) {
  const [first, ...rest] = String(name || 'Guest').trim().split(/\s+/);
  const r = await ask(`https://api.zoom.us/v2/${zoomPath(kind)}/${encodeURIComponent(meetingId)}/registrants`, await zoomAuth(), { email, first_name: first, last_name: rest.join(' ') || '-' });
  if (!r.join_url) throw problem('Zoom took the registration but is waiting for a host to approve it');
  return r.join_url;
}

/** Who came, and for how many minutes: Map(email → minutes). People who joined without an email cannot be matched. */
export async function zoomAttendance({ meetingId, kind }) {
  const minutes = new Map();
  let people = 0;
  let next = '';
  do {
    const r = await ask(`https://api.zoom.us/v2/report/${zoomPath(kind)}/${encodeURIComponent(meetingId)}/participants?page_size=300${next ? `&next_page_token=${encodeURIComponent(next)}` : ''}`, await zoomAuth(), null, 'GET');
    for (const p of r.participants || []) {
      people += 1;
      const email = String(p.user_email || '').trim().toLowerCase();
      if (email) minutes.set(email, (minutes.get(email) || 0) + (Number(p.duration) || 0) / 60);
    }
    next = r.next_page_token || '';
  } while (next);
  return { minutes, people };
}
