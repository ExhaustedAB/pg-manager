const express = require('express');
const { q, one, run, insert, NOW, today, addDays, monthLabel, inr } = require('../lib/util');
const { fail, auth, id: aid, activeTenancy } = require('../lib/access');
const billing = require('../lib/billing');
const payments = require('../lib/payments');
const { notify } = require('../lib/notify');

const r = express.Router();
r.use(auth('guest'));

const MEALS = ['breakfast', 'lunch', 'dinner'];
const DOC_TYPES = ['Aadhaar card', 'PAN card', 'Passport', 'Driving licence', 'Voter ID', 'College / Employee ID', 'Photo', 'Other'];
const MAX_UPLOAD = 5 * 1024 * 1024;
// detect file type from its first bytes rather than trusting the client
function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ['image/jpeg', 'jpg'];
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return ['image/png', 'png'];
  if (buf.slice(0, 5).toString() === '%PDF-') return ['application/pdf', 'pdf'];
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return ['image/webp', 'webp'];
  return null;
}
const ownInvoice = (guestId, invId) => one(`SELECT i.*, t.guest_id, r.property_id FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id JOIN rooms r ON r.id=t.room_id WHERE i.id=? AND t.guest_id=?`, aid(invId), guestId);

r.get('/home', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  const last = t ? null : await one(`SELECT t.*, r.room_no, p.name property_name FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE t.guest_id=? ORDER BY t.id DESC LIMIT 1`, req.user.id);
  if (!t) return res.json({ tenancy: null, lastStay: last });
  const roommates = await q(`SELECT u.name FROM tenancies t JOIN users u ON u.id=t.guest_id WHERE t.room_id=? AND t.status='active' AND t.guest_id!=?`, t.room_id, req.user.id);
  const unpaid = await q(`SELECT * FROM invoices WHERE tenancy_id=? AND status!='paid' ORDER BY due_date`, t.id);
  const notices = await q('SELECT * FROM notices WHERE property_id=? ORDER BY created_at DESC LIMIT 3', t.property_id);
  const openComplaints = (await one(`SELECT COUNT(*) c FROM complaints WHERE guest_id=? AND status!='resolved'`, req.user.id)).c;
  const dow = new Date().getDay();
  const menuToday = await q('SELECT meal, items FROM menu WHERE property_id=? AND day=?', t.property_id, dow);
  const docs = await q('SELECT status FROM documents WHERE guest_id=?', req.user.id);
  res.json({ tenancy: t, roommates, unpaid, notices, openComplaints, menuToday, docsCount: docs.length, docsVerified: docs.filter(d => d.status === 'verified').length });
});

// ---------- rent ----------
r.get('/invoices', async (req, res) => {
  const list = await q(`SELECT i.*, r.room_no, p.name property_name, p.upi_id, p.address FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE t.guest_id=? ORDER BY i.month DESC, i.is_rent DESC`, req.user.id);
  const items = list.length ? await q(`SELECT * FROM invoice_items WHERE invoice_id IN (${list.map(() => '?').join(',')}) ORDER BY id`, ...list.map(i => i.id)) : [];
  res.json(list.map(i => ({ ...i, items: items.filter(it => it.invoice_id === i.id) })));
});
r.post('/invoices/:id/pay', async (req, res) => {
  const inv = await ownInvoice(req.user.id, req.params.id);
  if (!inv) return fail(res, 404, 'Not found');
  if (inv.status !== 'due') return fail(res, 400, 'This invoice is already paid or awaiting verification');
  const { method, payment_ref } = req.body || {};
  if (!payment_ref) return fail(res, 400, 'Please enter the transaction / UTR reference');
  await run(`UPDATE invoices SET status='pending_verification', method=?, payment_ref=? WHERE id=?`, method || 'UPI', payment_ref, inv.id);
  const p = await one('SELECT owner_id FROM properties WHERE id=?', inv.property_id);
  await notify(p.owner_id, { title: `${req.user.name} says they paid ${inr(inv.amount)}`, body: `${method || 'UPI'} ref ${payment_ref}. Please verify.`, link: '#/', external: false });
  res.json({ ok: true });
});
// Razorpay: create order → client checkout → verify signature
r.post('/invoices/:id/razorpay-order', async (req, res) => {
  if (!payments.enabled()) return fail(res, 400, 'Online payment is not enabled');
  const inv = await ownInvoice(req.user.id, req.params.id);
  if (!inv || inv.status !== 'due') return fail(res, 400, 'Invoice is not payable');
  try {
    const order = await payments.createOrder({ amountRupees: inv.amount, receipt: `inv_${inv.id}`, notes: { invoice_id: String(inv.id), month: inv.month } });
    await run('UPDATE invoices SET gateway_order_id=? WHERE id=?', order.id, inv.id);
    res.json({ order_id: order.id, amount: order.amount, key_id: process.env.RAZORPAY_KEY_ID, name: req.user.name, email: req.user.email, phone: req.user.phone });
  } catch (e) { fail(res, 502, e.message); }
});
r.post('/invoices/:id/razorpay-verify', async (req, res) => {
  const inv = await ownInvoice(req.user.id, req.params.id);
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (!inv || !inv.gateway_order_id || inv.gateway_order_id !== razorpay_order_id) return fail(res, 400, 'Order mismatch');
  if (!payments.verifyCheckout(razorpay_order_id, razorpay_payment_id, razorpay_signature)) return fail(res, 400, 'Payment signature invalid');
  if (inv.status !== 'paid') await billing.markPaid(inv.id, { method: 'Razorpay', ref: razorpay_payment_id });
  const p = await one('SELECT owner_id FROM properties WHERE id=?', inv.property_id);
  await notify(p.owner_id, { title: `${req.user.name} paid ${inr(inv.amount)} online`, body: `Razorpay ${razorpay_payment_id}`, link: '#/rent', external: false });
  res.json({ ok: true });
});

// ---------- complaints & notices ----------
r.get('/complaints', async (req, res) => res.json(await q('SELECT * FROM complaints WHERE guest_id=? ORDER BY created_at DESC', req.user.id)));
r.post('/complaints', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  if (!t) return fail(res, 400, 'You do not have an active stay');
  const { category, description } = req.body || {};
  if (!category || !description) return fail(res, 400, 'Category and description are required');
  const id = await insert('INSERT INTO complaints (guest_id,property_id,category,description) VALUES (?,?,?,?)', req.user.id, t.property_id, category, description);
  await notify(t.owner_id, { title: `New complaint (${category}) – Room ${t.room_no}`, body: description, link: '#/complaints', external: false });
  res.json({ id });
});
r.get('/notices', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  res.json(t ? await q('SELECT * FROM notices WHERE property_id=? ORDER BY created_at DESC', t.property_id) : []);
});

// ---------- documents (KYC) ----------
r.get('/documents', async (req, res) => {
  res.json({ types: DOC_TYPES, items: await q('SELECT id, doc_type, original_name, mime, size, status, note, uploaded_at FROM documents WHERE guest_id=? ORDER BY uploaded_at DESC', req.user.id) });
});
r.post('/documents', async (req, res) => {
  const { doc_type, filename, data } = req.body || {};
  if (!DOC_TYPES.includes(doc_type)) return fail(res, 400, 'Choose a document type');
  if (!data) return fail(res, 400, 'Choose a file');
  const buf = Buffer.from(String(data).replace(/^data:[^,]*,/, ''), 'base64');
  if (buf.length > MAX_UPLOAD) return fail(res, 400, 'File is larger than 5 MB');
  const type = sniff(buf);
  if (!type) return fail(res, 400, 'Only JPG, PNG, WEBP or PDF files are allowed');
  const id = await insert('INSERT INTO documents (guest_id,doc_type,original_name,content,mime,size) VALUES (?,?,?,?,?,?)',
    req.user.id, doc_type, String(filename || 'document').slice(0, 120), buf, type[0], buf.length);
  const t = await activeTenancy(req.user.id);
  if (t) await notify(t.owner_id, { title: `${req.user.name} uploaded ${doc_type}`, body: 'Review it on the Documents page.', link: '#/documents', external: false });
  res.json({ id });
});
r.delete('/documents/:id', async (req, res) => {
  const d = await one('SELECT * FROM documents WHERE id=? AND guest_id=?', req.params.id, req.user.id);
  if (!d) return fail(res, 404, 'Not found');
  if (d.status === 'verified') return fail(res, 400, 'Verified documents cannot be deleted');
  await run('DELETE FROM documents WHERE id=?', d.id);
  res.json({ ok: true });
});

// ---------- rental agreement ----------
r.post('/agreement/accept', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  if (!t) return fail(res, 400, 'No active stay');
  if (t.agreement_accepted_at) return fail(res, 400, 'Agreement already accepted');
  const name = String(req.body?.signed_name || '').trim();
  if (name.toLowerCase() !== req.user.name.trim().toLowerCase()) return fail(res, 400, `Type your full name exactly as "${req.user.name}" to sign`);
  if (!req.body?.agree) return fail(res, 400, 'Please tick the box to agree');
  await run(`UPDATE tenancies SET agreement_accepted_at=${NOW}, agreement_signed_name=?, agreement_ip=? WHERE id=?`, name, req.ip, t.id);
  await notify(t.owner_id, { title: `${req.user.name} signed the rental agreement`, link: '#/guests', external: false });
  res.json({ ok: true });
});

// ---------- move-out notice ----------
r.post('/notice-to-vacate', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  if (!t) return fail(res, 400, 'No active stay');
  const date = req.body?.planned_exit_date;
  if (!date || date < today()) return fail(res, 400, 'Choose a future move-out date');
  await run('UPDATE tenancies SET notice_given_on=?, planned_exit_date=? WHERE id=?', today(), date, t.id);
  await notify(t.owner_id, { title: `${req.user.name} gave notice to vacate`, body: `Room ${t.room_no}, planned move-out ${date}.`, link: '#/guests' });
  res.json({ ok: true, short: date < addDays(today(), t.notice_period_days) });
});
r.delete('/notice-to-vacate', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  if (!t) return fail(res, 400, 'No active stay');
  await run('UPDATE tenancies SET notice_given_on=NULL, planned_exit_date=NULL WHERE id=?', t.id);
  await notify(t.owner_id, { title: `${req.user.name} withdrew their move-out notice`, link: '#/guests', external: false });
  res.json({ ok: true });
});

// ---------- food ----------
r.get('/food', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  if (!t) return res.json({ menu: [], skips: [] });
  res.json({
    menu: await q('SELECT day, meal, items FROM menu WHERE property_id=?', t.property_id),
    skips: await q('SELECT date, meal FROM meal_skips WHERE guest_id=? AND date>=?', req.user.id, today()),
  });
});
r.post('/food/skip', async (req, res) => {
  const { date, meal, skip } = req.body || {};
  if (!MEALS.includes(meal)) return fail(res, 400, 'Bad meal');
  if (!date || date <= today()) return fail(res, 400, 'Meals can be changed from tomorrow onwards');
  if (date > addDays(today(), 14)) return fail(res, 400, 'Up to 14 days ahead only');
  if (skip) await run('INSERT INTO meal_skips (guest_id,date,meal) VALUES (?,?,?) ON CONFLICT DO NOTHING', req.user.id, date, meal);
  else await run('DELETE FROM meal_skips WHERE guest_id=? AND date=? AND meal=?', req.user.id, date, meal);
  res.json({ ok: true });
});

// ---------- visitors ----------
r.get('/visitors', async (req, res) => res.json(await q('SELECT * FROM visitors WHERE guest_id=? ORDER BY COALESCE(expected_on, created_at) DESC LIMIT 50', req.user.id)));
r.post('/visitors', async (req, res) => {
  const t = await activeTenancy(req.user.id);
  if (!t) return fail(res, 400, 'No active stay');
  const { visitor_name, phone, purpose, expected_on } = req.body || {};
  if (!visitor_name || !expected_on) return fail(res, 400, 'Visitor name and date are required');
  if (expected_on < today()) return fail(res, 400, 'Date cannot be in the past');
  const id = await insert('INSERT INTO visitors (property_id,guest_id,visitor_name,phone,purpose,expected_on) VALUES (?,?,?,?,?,?)',
    t.property_id, req.user.id, visitor_name, phone || '', purpose || '', expected_on);
  await notify(t.owner_id, { title: `Visitor expected: ${visitor_name}`, body: `For ${req.user.name} (Room ${t.room_no}) on ${expected_on}`, link: '#/visitors', external: false });
  res.json({ id });
});
r.delete('/visitors/:id', async (req, res) => {
  const v = await one(`SELECT * FROM visitors WHERE id=? AND guest_id=? AND status='expected'`, req.params.id, req.user.id);
  if (!v) return fail(res, 404, 'Not found');
  await run(`UPDATE visitors SET status='cancelled' WHERE id=?`, v.id);
  res.json({ ok: true });
});

module.exports = r;
