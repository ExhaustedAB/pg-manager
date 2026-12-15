// Routes shared by owners and guests: auth, notifications, agreements, document files, payment webhook.
const express = require('express');
const crypto = require('crypto');
const { hashPassword, verifyPassword } = require('../db');
const { q, one, run, NOW } = require('../lib/util');
const scheduler = require('../lib/scheduler');
const { fail, auth, id, ownedGuest } = require('../lib/access');
const payments = require('../lib/payments');
const billing = require('../lib/billing');
const { channels, sendEmail } = require('../lib/notify');
const limiter = require('../lib/ratelimit');

const r = express.Router();

// ---------- auth ----------
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');   // same format as NOW in db.js
const tooMany = (res) => fail(res, 429, 'Too many attempts. Please wait 15 minutes and try again.');
const MIN15 = 15 * 60 * 1000, HOUR = 60 * 60 * 1000;

r.post('/register', async (req, res) => {
  if (!limiter.allow('reg:' + req.ip, 10, HOUR)) return tooMany(res);
  const { password } = req.body || {};
  const name = String(req.body?.name || '').trim(), email = String(req.body?.email || '').trim().toLowerCase(), phone = String(req.body?.phone || '').trim();
  if (!name || !email || !password || String(password).length < 6) return fail(res, 400, 'Name, email and a 6+ character password are required');
  if (!EMAIL_RE.test(email) || email.length > 200) return fail(res, 400, 'Enter a valid email address');
  if (name.length > 100 || phone.length > 20) return fail(res, 400, 'Name or phone is too long');
  if (await one('SELECT 1 x FROM users WHERE email=?', email)) return fail(res, 400, 'Email already registered');
  await run(`INSERT INTO users (name,email,phone,password_hash,role) VALUES (?,?,?,?,'owner')`, name, email, phone, hashPassword(String(password)));
  res.json({ ok: true });
});

r.post('/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase(), password = String(req.body?.password || '');
  const key = `login:${req.ip}:${email}`;
  if (limiter.blocked(key, 8) || !limiter.allow('loginip:' + req.ip, 60, MIN15)) return tooMany(res);
  const u = email && await one('SELECT * FROM users WHERE email=?', email);
  if (!u || !verifyPassword(password, u.password_hash)) { limiter.allow(key, 8, MIN15); return fail(res, 401, 'Invalid email or password'); }
  limiter.clear(key);
  const token = crypto.randomBytes(24).toString('hex');
  await run('INSERT INTO sessions (token,user_id) VALUES (?,?)', token, u.id);
  res.json({ token, user: { id: u.id, name: u.name, email: u.email, role: u.role } });
});

r.post('/logout', auth(), async (req, res) => {
  await run('DELETE FROM sessions WHERE token=?', req.token);
  res.json({ ok: true });
});

// Forgot password: emails a one-time link (valid 30 minutes). The answer never reveals whether the email exists.
r.post('/forgot', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return fail(res, 400, 'Enter the email you log in with');
  if (!limiter.allow('forgotip:' + req.ip, 10, MIN15) || !limiter.allow('forgot:' + email, 3, HOUR)) return tooMany(res);
  const emailOn = channels().email;
  const u = await one(`SELECT id, name, email, role, password_hash FROM users WHERE email=?`, email);
  if (emailOn && u && !String(u.password_hash).startsWith('disabled:')) {
    const token = crypto.randomBytes(32).toString('hex');
    await run('DELETE FROM password_resets WHERE user_id=? AND used_at IS NULL', u.id);
    await run('INSERT INTO password_resets (token_hash,user_id,expires_at) VALUES (?,?,?)', sha(token), u.id, utc(Date.now() + 30 * 60 * 1000));
    const origin = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const link = `${origin}/#/reset?token=${token}`;
    sendEmail(u.email, 'Reset your Sparoo password',
      `Hi ${u.name},\n\nSomeone (hopefully you) asked to reset your Sparoo password. Open this link within 30 minutes to choose a new one:\n\n${link}\n\nIf you didn't ask for this, ignore this email — your password stays the same.\n\n— Sparoo`)
      .catch(e => console.warn('[forgot] email failed:', e.message));
  }
  res.json({ ok: true, email: emailOn });
});

r.post('/reset', async (req, res) => {
  const token = String(req.body?.token || ''), password = String(req.body?.password || '');
  if (!limiter.allow('reset:' + req.ip, 20, MIN15)) return tooMany(res);
  if (password.length < 6) return fail(res, 400, 'New password must be 6+ characters');
  const row = /^[a-f0-9]{64}$/.test(token) && await one(`SELECT * FROM password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at > ?`, sha(token), utc(Date.now()));
  if (!row) return fail(res, 400, 'This reset link is invalid or has expired. Ask for a new one.');
  await run('UPDATE password_resets SET used_at=? WHERE token_hash=?', utc(Date.now()), row.token_hash);
  await run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(password), row.user_id);
  await run('DELETE FROM sessions WHERE user_id=?', row.user_id);   // log out everywhere
  res.json({ ok: true });
});

r.get('/me', auth(), async (req, res) => {
  const { permissions, ...user } = req.user;
  // whose brand to show: the owner themself, the team member's owner, or the guest's current PG owner
  const brandOwner = user.role === 'owner' ? user.id : user.role === 'staff' ? user.owner_id
    : (await one(`SELECT p.owner_id FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE t.guest_id=? ORDER BY t.status, t.id DESC LIMIT 1`, user.id))?.owner_id;
  const brand = brandOwner ? await one('SELECT id owner_id, brand_name, brand_color, (logo IS NOT NULL) has_logo FROM users WHERE id=?', brandOwner) : null;
  res.json({ ...user, perms: req.perms || [], brand });
});

r.put('/me', auth(), async (req, res) => {
  const name = String(req.body?.name || '').trim(), phone = String(req.body?.phone || '').trim();
  if (!name) return fail(res, 400, 'Name is required');
  if (name.length > 100 || phone.length > 20) return fail(res, 400, 'Name or phone is too long');
  await run('UPDATE users SET name=?, phone=? WHERE id=?', name, phone, req.user.id);
  res.json({ ok: true });
});

r.post('/change-password', auth(), async (req, res) => {
  const { current, next: nw } = req.body || {};
  if (!limiter.allow('chpw:' + req.user.id, 10, MIN15)) return tooMany(res);
  const u = await one('SELECT * FROM users WHERE id=?', req.user.id);
  if (!verifyPassword(String(current || ''), u.password_hash)) return fail(res, 400, 'Current password is wrong');
  if (!nw || String(nw).length < 6) return fail(res, 400, 'New password must be 6+ characters');
  await run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(String(nw)), u.id);
  await run('DELETE FROM sessions WHERE user_id=? AND token<>?', u.id, req.token);   // other devices are logged out
  res.json({ ok: true });
});

// also used by an uptime pinger on free hosting: keeps the app awake and lets hourly jobs run
r.get('/health', async (req, res) => { await one('SELECT 1 x'); scheduler.kick(); res.json({ ok: true }); });

// which optional integrations are switched on (front end adapts to these)
r.get('/config', async (req, res) => res.json({ demo: !!req.app.locals.demo, razorpay: payments.enabled() ? { key_id: process.env.RAZORPAY_KEY_ID } : null, channels: channels(), support: process.env.SUPPORT_CONTACT || '' }));

// ---------- notifications ----------
r.get('/notifications', auth(), async (req, res) => {
  res.json({
    unread: (await one('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL', req.user.id)).c,
    items: await q('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', req.user.id),
  });
});
r.post('/notifications/read', auth(), async (req, res) => {
  await run(`UPDATE notifications SET read_at=${NOW} WHERE user_id=? AND read_at IS NULL`, req.user.id);
  res.json({ ok: true });
});

// ---------- rental agreement (owner of the property, or the guest themself) ----------
r.get('/agreement/:tenancyId/signature', auth(), async (req, res) => {
  const t = await one('SELECT t.guest_id, t.signature, p.owner_id FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE t.id=?', id(req.params.tenancyId));
  const mayView = req.user.role === 'guest' ? t?.guest_id === req.user.id : t?.owner_id === req.ownerId && req.can('guests');
  if (!t?.signature || !mayView) return res.status(404).end();
  res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'private, no-store');
  res.end(Buffer.from(t.signature));
});
r.get('/agreement/:tenancyId', auth(), async (req, res) => {
  const t = await one(`SELECT t.*, r.room_no, r.room_type, p.name property_name, p.address, p.city, p.house_rules, p.notice_period_days,
      p.due_day, p.late_fee_type, p.late_fee_amount, p.grace_days, p.electricity_rate, p.owner_id,
      g.name guest_name, g.email guest_email, g.phone guest_phone, o.name owner_name, o.phone owner_phone
    FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id JOIN users g ON g.id=t.guest_id JOIN users o ON o.id=p.owner_id
    WHERE t.id=?`, id(req.params.tenancyId));
  const mayView = req.user.role === 'guest' ? t?.guest_id === req.user.id : t?.owner_id === req.ownerId && req.can('guests');
  if (!t || !mayView) return fail(res, 404, 'Not found');
  const { signature, ...rest } = t;
  res.json({ ...rest, has_signature: !!signature });
});

// ---------- documents: stream a file to its guest or that guest's owner ----------
r.get('/documents/:id/file', auth(), async (req, res) => {
  const d = await one('SELECT * FROM documents WHERE id=?', id(req.params.id));
  if (!d) return fail(res, 404, 'Not found');
  const allowed = req.user.role === 'guest' ? d.guest_id === req.user.id : req.can('documents') && !!(await ownedGuest(req.ownerId, d.guest_id));
  if (!allowed) return fail(res, 404, 'Not found');
  res.setHeader('Content-Type', d.mime);
  res.setHeader('Content-Disposition', `inline; filename="${d.original_name.replace(/[^\w.\- ]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(Buffer.from(d.content));
});

// ---------- Razorpay webhook (raw body is attached in server.js) ----------
r.post('/webhooks/razorpay', async (req, res) => {
  if (!payments.verifyWebhook(req.rawBody || '', req.headers['x-razorpay-signature'])) return fail(res, 400, 'Bad signature');
  const ev = req.body || {};
  if (ev.event === 'payment.captured' || ev.event === 'order.paid') {
    const pay = ev.payload?.payment?.entity;
    const orderId = pay?.order_id || ev.payload?.order?.entity?.id;
    const inv = orderId && await one('SELECT * FROM invoices WHERE gateway_order_id=?', orderId);
    if (inv && inv.status !== 'paid') await billing.markPaid(inv.id, { method: 'Razorpay', ref: pay?.id || orderId });
  }
  res.json({ ok: true });
});

module.exports = r;
