import { Template } from './models.js';
import { str } from './util.js';

/** One WhatsApp template as Meta (or Amplifeed's copy of Meta's) writes it, in our shape. */
export function fromMetaTemplate(t) {
  const part = (type) => (t.components || []).find((c) => String(c.type).toUpperCase() === type);
  const header = part('HEADER');
  return {
    channel: 'whatsapp', name: str(t.name, 200), lang: str(t.language, 10), category: str(t.category, 20).toUpperCase(), status: str(t.status, 20).toUpperCase(),
    body: String(part('BODY')?.text || t.body || '').slice(0, 2000), header: header ? str(header.format, 20).toUpperCase() || 'TEXT' : '', footer: str(part('FOOTER')?.text, 200),
    buttons: (part('BUTTONS')?.buttons || []).map((b) => ({ type: str(b.type, 20).toUpperCase(), text: str(b.text, 60), url: str(b.url, 600) })),
  };
}
export const saveWhatsApp = (rows, source) => Promise.all(rows.map(fromMetaTemplate).filter((t) => t.name && t.body).map(({ channel, name, lang, ...t }) =>
  Template.updateOne({ channel, name, lang }, { $set: { ...t, source } }, { upsert: true })));
