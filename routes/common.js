// Routes shared by owners and guests: auth, notifications, agreements, document files, payment webhook.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { hashPassword, verifyPassword } = require('../db');
const { q, one, run } = require('../lib/util');
const { fail, auth, ownedTenancy, ownedGuest } = require('../lib/access');
const payments = require('../lib/payments');
const billing = require('../lib/billing');
const { channels } = require('../lib/notify');

const r = express.Router();
const { UPLOADS } = require('../lib/paths');

// ---------- auth ----------
r.post('/register', (req, res) => {
  const { name, email, phone, password } = req.body || {};
  if (!name || !email || !password || password.length < 6) return fail(res, 400, 'Name, email and a 6+ character password are required');
  if (one('SELECT 1 FROM users WHERE email=?', email.toLowerCase())) return fail(res, 400, 'Email already registered');
  run(`INSERT INTO users (name,email,phone,password_hash,role) VALUES (?,?,?,?,'owner')`, name, email.toLowerCase(), phone || '', hashPassword(password));
  res.json({ ok: true });
});

r.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const u = email && one('SELECT * FROM users WHERE email=?', String(email).toLowerCase());
  if (!u || !verifyPassword(password || '', u.password_hash)) return fail(res, 401, 'Invalid email or password');
  const token = crypto.randomBytes(24).toString('hex');
  run('INSERT INTO sessions (token,user_id) VALUES (?,?)', token, u.id);
  res.json({ token, user: { id: u.id, name: u.name, email: u.email, role: u.role } });
});

r.post('/logout', auth(), (req, res) => {
  run('DELETE FROM sessions WHERE token=?', req.headers.authorization.replace('Bearer ', ''));
  res.json({ ok: true });
});

r.get('/me', auth(), (req, res) => res.json(req.user));

r.put('/me', auth(), (req, res) => {
  const { name, phone } = req.body || {};
  if (!name) return fail(res, 400, 'Name is required');
  run('UPDATE users SET name=?, phone=? WHERE id=?', name, phone || '', req.user.id);
  res.json({ ok: true });
});

r.post('/change-password', auth(), (req, res) => {
  const { current, next: nw } = req.body || {};
  const u = one('SELECT * FROM users WHERE id=?', req.user.id);
  if (!verifyPassword(current || '', u.password_hash)) return fail(res, 400, 'Current password is wrong');
  if (!nw || nw.length < 6) return fail(res, 400, 'New password must be 6+ characters');
  run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(nw), u.id);
  res.json({ ok: true });
});

r.get('/health', (req, res) => { one('SELECT 1 x'); res.json({ ok: true }); });

// which optional integrations are switched on (front end adapts to these)
r.get('/config', (req, res) => res.json({ razorpay: payments.enabled() ? { key_id: process.env.RAZORPAY_KEY_ID } : null, channels: channels() }));

// ---------- notifications ----------
r.get('/notifications', auth(), (req, res) => {
  res.json({
    unread: one('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL', req.user.id).c,
    items: q('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', req.user.id),
  });
});
r.post('/notifications/read', auth(), (req, res) => {
  run(`UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL`, req.user.id);
  res.json({ ok: true });
});

// ---------- rental agreement (owner of the property, or the guest themself) ----------
r.get('/agreement/:tenancyId', auth(), (req, res) => {
  const t = one(`SELECT t.*, r.room_no, r.room_type, p.name property_name, p.address, p.city, p.house_rules, p.notice_period_days,
      p.due_day, p.late_fee_type, p.late_fee_amount, p.grace_days, p.electricity_rate, p.owner_id,
      g.name guest_name, g.email guest_email, g.phone guest_phone, o.name owner_name, o.phone owner_phone
    FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id JOIN users g ON g.id=t.guest_id JOIN users o ON o.id=p.owner_id
    WHERE t.id=?`, req.params.tenancyId);
  if (!t || (req.user.role === 'owner' ? t.owner_id !== req.user.id : t.guest_id !== req.user.id)) return fail(res, 404, 'Not found');
  res.json(t);
});

// ---------- documents: stream a file to its guest or that guest's owner ----------
r.get('/documents/:id/file', auth(), (req, res) => {
  const d = one('SELECT * FROM documents WHERE id=?', req.params.id);
  if (!d) return fail(res, 404, 'Not found');
  const allowed = req.user.role === 'guest' ? d.guest_id === req.user.id : !!ownedGuest(req.user.id, d.guest_id);
  if (!allowed) return fail(res, 404, 'Not found');
  res.setHeader('Content-Type', d.mime);
  res.setHeader('Content-Disposition', `inline; filename="${d.original_name.replace(/[^\w.\- ]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(path.join(UPLOADS, d.stored_name)).on('error', () => fail(res, 404, 'File missing')).pipe(res);
});

// ---------- Razorpay webhook (raw body is attached in server.js) ----------
r.post('/webhooks/razorpay', (req, res) => {
  if (!payments.verifyWebhook(req.rawBody || '', req.headers['x-razorpay-signature'])) return fail(res, 400, 'Bad signature');
  const ev = req.body || {};
  if (ev.event === 'payment.captured' || ev.event === 'order.paid') {
    const pay = ev.payload?.payment?.entity;
    const orderId = pay?.order_id || ev.payload?.order?.entity?.id;
    const inv = orderId && one('SELECT * FROM invoices WHERE gateway_order_id=?', orderId);
    if (inv && inv.status !== 'paid') billing.markPaid(inv.id, { method: 'Razorpay', ref: pay?.id || orderId });
  }
  res.json({ ok: true });
});

module.exports = r;
