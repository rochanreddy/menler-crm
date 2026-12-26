import { Lead, Message } from './models.js';
import { sendEmail, sendWhatsApp } from './channels.js';

/** Free replies are allowed for a day after someone last wrote. After that, only an approved template. */
export const CHAT_OPEN = 24 * 3600_000;
export const chatOpen = (lead, now = Date.now()) => !!lead.waInAt && now - new Date(lead.waInAt).getTime() < CHAT_OPEN;

/**
 * Sends one message and keeps it. The record is made first: WhatsApp reports
 * "delivered" within a moment, and it has to find something to mark.
 */
export async function sendTo(leadId, channel, m, { from = null, user = null, unsubscribe = '', bulk = false } = {}) {
  const row = leadId ? await Message.create({
    lead: leadId, dir: 'out', channel, body: String(m.body || '').slice(0, 5000), subject: m.subject || '', template: m.chat ? '' : m.template || '',
    ...(m.buttons?.length ? { buttons: m.buttons } : {}), from, user,
  }) : null;
  let id;
  try {
    id = channel === 'whatsapp' ? await sendWhatsApp(m) : await sendEmail({ to: m.to, subject: m.subject, html: m.html, text: m.text, unsubscribe, bulk });
  } catch (err) {
    if (row) await Message.updateOne({ _id: row._id }, { $set: { status: 'failed', error: err.message } });
    throw err;
  }
  // It has gone out. Trouble writing that down must not make it look unsent, or it would be sent again.
  if (row) {
    try {
      await Message.updateOne({ _id: row._id }, { $set: { ...(channel === 'whatsapp' && id ? { waId: id } : {}), status: 'sent' } });
      if (channel === 'whatsapp') await Lead.updateOne({ _id: leadId }, { $set: { waAt: row.at, waText: row.body.slice(0, 160) } });
    } catch (err) { console.error('[messages] sent, but not recorded:', err.message); }
  }
  return id;
}

const RANK = ['sending', 'sent', 'delivered', 'read'];
/** Sent, delivered, read, failed. They can arrive out of order, so it only ever moves forward. */
export async function markMessage(waId, status, error = '') {
  if (status === 'failed') return (await Message.updateOne({ waId, status: { $ne: 'read' } }, { $set: { status, error: String(error).slice(0, 300) } })).matchedCount > 0;
  const i = RANK.indexOf(status);
  if (i < 0) return true;
  if ((await Message.updateOne({ waId, status: { $in: RANK.slice(0, i) } }, { $set: { status } })).matchedCount) return true;
  return !!(await Message.exists({ waId }));
}
