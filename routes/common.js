// Routes shared by owners and guests: auth, notifications, agreements, document files, payment webhook.
const express = require('express');
const crypto = require('crypto');
const { hashPassword, verifyPassword } = require('../db');
const { q, one, run, NOW } = require('../lib/util');
const scheduler = require('../lib/scheduler');
const { fail, auth, id, ownedGuest } = require('../lib/access');
const payments = require('../lib/payments');
const billing = require('../lib/billing');
const { channels } = require('../lib/notify');

const r = express.Router();

// ---------- auth ----------
r.post('/register', async (req, res) => {
  const { name, email, phone, password } = req.body || {};
  if (!name || !email || !password || password.length < 6) return fail(res, 400, 'Name, email and a 6+ character password are required');
  if (await one('SELECT 1 FROM users WHERE email=?', email.toLowerCase())) return fail(res, 400, 'Email already registered');
  await run(`INSERT INTO users (name,email,phone,password_hash,role) VALUES (?,?,?,?,'owner')`, name, email.toLowerCase(), phone || '', hashPassword(password));
  res.json({ ok: true });
});

r.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  const u = email && await one('SELECT * FROM users WHERE email=?', String(email).toLowerCase());
  if (!u || !verifyPassword(password || '', u.password_hash)) return fail(res, 401, 'Invalid email or password');
  const token = crypto.randomBytes(24).toString('hex');
  await run('INSERT INTO sessions (token,user_id) VALUES (?,?)', token, u.id);
  res.json({ token, user: { id: u.id, name: u.name, email: u.email, role: u.role } });
});

r.post('/logout', auth(), async (req, res) => {
  await run('DELETE FROM sessions WHERE token=?', req.headers.authorization.replace('Bearer ', ''));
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
  const { name, phone } = req.body || {};
  if (!name) return fail(res, 400, 'Name is required');
  await run('UPDATE users SET name=?, phone=? WHERE id=?', name, phone || '', req.user.id);
  res.json({ ok: true });
});

r.post('/change-password', auth(), async (req, res) => {
  const { current, next: nw } = req.body || {};
  const u = await one('SELECT * FROM users WHERE id=?', req.user.id);
  if (!verifyPassword(current || '', u.password_hash)) return fail(res, 400, 'Current password is wrong');
  if (!nw || nw.length < 6) return fail(res, 400, 'New password must be 6+ characters');
  await run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(nw), u.id);
  res.json({ ok: true });
});

// also used by an uptime pinger on free hosting: keeps the app awake and lets hourly jobs run
r.get('/health', async (req, res) => { await one('SELECT 1 x'); scheduler.kick(); res.json({ ok: true }); });

// which optional integrations are switched on (front end adapts to these)
r.get('/config', async (req, res) => res.json({ demo: !!req.app.locals.demo, razorpay: payments.enabled() ? { key_id: process.env.RAZORPAY_KEY_ID } : null, channels: channels() }));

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
