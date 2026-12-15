// Notifications: always stored in-app; additionally sent by email / SMS / WhatsApp
// when the matching environment variables are configured (see README).
const { one, run } = require('./util');

let mailer = null;
if (process.env.SMTP_HOST) {
  const nodemailer = require('nodemailer');
  mailer = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: +process.env.SMTP_PORT || 587,
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

// Email over HTTPS via Brevo (free plan, works on hosts that block SMTP ports): BREVO_API_KEY + MAIL_FROM
const brevo = () => !!(process.env.BREVO_API_KEY && process.env.MAIL_FROM);

const channels = () => ({
  inApp: true,
  email: !!mailer || brevo(),
  sms: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM),
  whatsapp: !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID),
});

// Indian mobile numbers → E.164; other formats are passed through if they already start with +
function e164(phone) {
  if (!phone) return null;
  const p = String(phone).trim();
  if (p.startsWith('+')) return p.replace(/[^\d+]/g, '');
  const digits = p.replace(/\D/g, '');
  if (digits.length === 10) return '+91' + digits;
  if (digits.length === 12 && digits.startsWith('91')) return '+' + digits;
  return null;
}

async function sendEmail(to, subject, text) {
  if (brevo()) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ sender: { email: process.env.MAIL_FROM, name: process.env.MAIL_FROM_NAME || 'Sparoo' }, to: [{ email: to }], subject, textContent: text }),
    });
    if (!res.ok) throw new Error('Brevo ' + res.status + ' ' + (await res.text()).slice(0, 200));
    return;
  }
  await mailer.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, text });
}
async function sendSms(to, text) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64') },
    body: new URLSearchParams({ To: to, From: process.env.TWILIO_FROM, Body: text }),
  });
  if (!res.ok) throw new Error('Twilio ' + res.status + ' ' + (await res.text()).slice(0, 200));
}
// WhatsApp Cloud API. Business-initiated messages need an approved template: set WHATSAPP_TEMPLATE to a
// template with ONE body variable ({{1}}) and the full message is passed into it. Without a template,
// a plain text message is sent (only delivered inside the 24h customer-service window).
async function sendWhatsApp(to, text) {
  const tpl = process.env.WHATSAPP_TEMPLATE;
  const body = tpl
    ? { messaging_product: 'whatsapp', to: to.replace('+', ''), type: 'template',
        template: { name: tpl, language: { code: process.env.WHATSAPP_TEMPLATE_LANG || 'en' },
          components: [{ type: 'body', parameters: [{ type: 'text', text: text.slice(0, 1000) }] }] } }
    : { messaging_product: 'whatsapp', to: to.replace('+', ''), type: 'text', text: { body: text } };
  const res = await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('WhatsApp ' + res.status + ' ' + (await res.text()).slice(0, 200));
}

/**
 * notify(userId, { title, body, link, key, external })
 *  - key: optional dedupe key; a notification with the same key is never created twice
 *  - external: also send via email/SMS/WhatsApp (default true)
 * Returns true if a new notification was created.
 */
async function notify(userId, { title, body = '', link = '', key = null, external = true }) {
  const r = await run('INSERT INTO notifications (user_id,title,body,link,dedupe_key) VALUES (?,?,?,?,?) ON CONFLICT (dedupe_key) DO NOTHING', userId, title, body, link, key);
  if (!r.changes) return false;
  if (external) {
    const u = await one('SELECT name,email,phone FROM users WHERE id=?', userId);
    const text = `${title}\n${body}`.trim();
    const c = channels(), phone = e164(u?.phone);
    const jobs = [];
    if (c.email && u?.email) jobs.push(sendEmail(u.email, title, body + '\n\n— Sparoo'));
    if (c.sms && phone) jobs.push(sendSms(phone, text));
    if (c.whatsapp && phone) jobs.push(sendWhatsApp(phone, text));
    Promise.allSettled(jobs).then(rs => rs.forEach(x => x.status === 'rejected' && console.warn('[notify]', x.reason.message)));
  }
  return true;
}

module.exports = { notify, channels, e164, sendEmail };
