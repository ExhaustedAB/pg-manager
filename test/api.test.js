// Run with: npm test   (uses a throwaway database, never touches pg.db)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pgm-test-'));
// TEST_DATABASE_URL=postgres://… runs the suite against a real Postgres server instead of in-memory PGlite
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; else process.env.DB_PATH = 'memory';
process.env.SEED_DEMO = 'true';
process.env.RAZORPAY_KEY_ID = 'rzp_test_dummy';
process.env.RAZORPAY_KEY_SECRET = 'test_secret';
process.env.RAZORPAY_WEBHOOK_SECRET = 'hook_secret';

const app = require('../server');
const { seed } = require('../lib/seed');
const billing = require('../lib/billing');
const { q, one, run, today, thisMonth, addDays } = require('../lib/util');
const { init, db } = require('../db');

let server, base;
before(async () => {
  if (process.env.TEST_DATABASE_URL) {
    // the suite wipes its database first — only allowed on a database whose name contains "test"
    if (!/test/i.test(new URL(process.env.TEST_DATABASE_URL).pathname)) throw new Error('TEST_DATABASE_URL must point to a database with "test" in its name (it gets wiped)');
    await db.connect(); await db.run('DROP SCHEMA IF EXISTS public CASCADE'); await db.run('CREATE SCHEMA public');
  }
  await init(); await seed(); server = app.listen(0); await new Promise(r => server.once('listening', r)); base = `http://localhost:${server.address().port}/api`; });
after(async () => { server.close(); await db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(method, url, token, body) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const login = async (email, password) => (await call('POST', '/login', null, { email, password })).body.token;

test('auth: wrong password rejected, roles enforced', async () => {
  assert.equal((await call('POST', '/login', null, { email: 'owner@demo.com', password: 'nope' })).status, 401);
  const g = await login('guest@demo.com', 'guest123');
  assert.equal((await call('GET', '/owner/dashboard', g)).status, 403);
});

test('owner isolation: a second owner cannot see or touch the first owner\'s data', async () => {
  await call('POST', '/register', null, { name: 'Other', email: 'other@x.com', password: 'secret1' });
  const o2 = await login('other@x.com', 'secret1');
  assert.deepEqual((await call('GET', '/owner/properties', o2)).body, []);
  assert.equal((await call('GET', '/owner/properties/1/rooms', o2)).status, 404);
  assert.equal((await call('POST', '/owner/invoices/1/mark-paid', o2, {})).status, 404);
  assert.equal((await call('POST', '/owner/tenancies/1/vacate', o2, {})).status, 404);
  assert.equal((await call('GET', '/agreement/1', o2)).status, 404);
  assert.equal((await call('GET', '/owner/invoices', o2)).body.length, 0);
});

test('adding a guest creates login + first invoice; full room rejected', async () => {
  const o = await login('owner@demo.com', 'owner123');
  const r = await call('POST', '/owner/guests', o, { name: 'New Guy', email: 'new@x.com', room_id: 3, start_date: today(), rent: 12000, deposit: 24000 });
  assert.equal(r.status, 200);
  assert.ok(r.body.tempPassword);
  const inv = await one('SELECT * FROM invoices WHERE tenancy_id=?', r.body.tenancy_id);
  assert.equal(inv.amount, 12000);
  const full = await call('POST', '/owner/guests', o, { name: 'X', email: 'x2@x.com', room_id: 3, start_date: today() });
  assert.equal(full.status, 400);
});

test('electricity is split equally between room occupants and added to their bills', async () => {
  const o = await login('owner@demo.com', 'owner123');
  const m = thisMonth();
  const r = await call('POST', '/owner/properties/1/electricity', o, { month: m, rate: 10, readings: [{ room_id: 2, prev_reading: 1000, curr_reading: 1120 }] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.results[0], { room: '102', units: 120, amount: 1200, perGuest: 600 });
  const items = await q(`SELECT it.amount FROM invoice_items it JOIN invoices i ON i.id=it.invoice_id JOIN tenancies t ON t.id=i.tenancy_id
    WHERE t.room_id=2 AND it.kind='electricity' AND i.month=?`, m);
  assert.equal(items.length, 2);
  assert.ok(items.every(i => i.amount === 600));
  // Arjun's rent for this month was already paid in the seed → his share must go on a separate bill
  const supp = await one(`SELECT i.* FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id WHERE t.guest_id=(SELECT id FROM users WHERE email='arjun@demo.com') AND i.month=? AND i.is_rent=0`, m);
  assert.equal(supp.amount, 600);
  // second entry for the same month is skipped
  const again = await call('POST', '/owner/properties/1/electricity', o, { month: m, rate: 10, readings: [{ room_id: 2, prev_reading: 1120, curr_reading: 1200 }] });
  assert.equal(again.body.results[0].skipped, 'already billed');
});

test('late fee: per-day after grace period, capped, recalculated not duplicated', async () => {
  // seed: Sunrise PG = ₹50/day, 2 grace days, cap ₹1000. Karan has an unpaid invoice from last month.
  const inv = await one(`SELECT i.* FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id JOIN users u ON u.id=t.guest_id WHERE u.email='karan@demo.com' AND i.status='due' ORDER BY i.month LIMIT 1`);
  const base = (await one(`SELECT SUM(amount) s FROM invoice_items WHERE invoice_id=? AND kind!='late_fee'`, inv.id)).s;
  await billing.applyLateFees(addDays(inv.due_date, 2));            // inside grace period
  assert.equal((await one(`SELECT COUNT(*) c FROM invoice_items WHERE invoice_id=? AND kind='late_fee'`, inv.id)).c, 0);
  await billing.applyLateFees(addDays(inv.due_date, 5));            // 3 days late → ₹150
  assert.equal((await one('SELECT amount FROM invoices WHERE id=?', inv.id)).amount, base + 150);
  await billing.applyLateFees(addDays(inv.due_date, 6));            // 4 days → ₹200, still a single line
  assert.equal((await one(`SELECT COUNT(*) c FROM invoice_items WHERE invoice_id=? AND kind='late_fee'`, inv.id)).c, 1);
  assert.equal((await one('SELECT amount FROM invoices WHERE id=?', inv.id)).amount, base + 200);
  await billing.applyLateFees(addDays(inv.due_date, 200));          // capped at ₹1000
  assert.equal((await one('SELECT amount FROM invoices WHERE id=?', inv.id)).amount, base + 1000);
});

test('reminders are sent once per milestone', async () => {
  const inv = await one(`SELECT * FROM invoices WHERE status='due' ORDER BY id LIMIT 1`);
  const before = (await one('SELECT COUNT(*) c FROM notifications')).c;
  await billing.sendReminders(addDays(inv.due_date, -3));
  await billing.sendReminders(addDays(inv.due_date, -3));
  const k = (await one('SELECT COUNT(*) c FROM notifications WHERE dedupe_key=?', `remind:${inv.id}:pre3`)).c;
  assert.equal(k, 1);
  assert.ok((await one('SELECT COUNT(*) c FROM notifications')).c > before);
});

test('guest UPI claim → owner verifies → paid', async () => {
  const g = await login('guest@demo.com', 'guest123'), o = await login('owner@demo.com', 'owner123');
  const inv = (await call('GET', '/guest/invoices', g)).body.find(i => i.status === 'due');
  assert.equal((await call('POST', `/guest/invoices/${inv.id}/pay`, g, { method: 'UPI', payment_ref: 'UTR1' })).status, 200);
  assert.equal((await call('POST', `/guest/invoices/${inv.id}/pay`, g, { method: 'UPI', payment_ref: 'UTR1' })).status, 400);
  assert.equal((await call('POST', `/owner/invoices/${inv.id}/mark-paid`, o, {})).status, 200);
  assert.equal((await one('SELECT status FROM invoices WHERE id=?', inv.id)).status, 'paid');
});

test('razorpay: checkout signature verified; forged signature rejected; webhook marks paid', async () => {
  const k = await login('karan@demo.com', 'guest123');
  const invs = (await call('GET', '/guest/invoices', k)).body.filter(i => i.status === 'due');
  // pretend orders were created (the real call goes to Razorpay's servers)
  await run('UPDATE invoices SET gateway_order_id=? WHERE id=?', 'order_A', invs[0].id);
  await run('UPDATE invoices SET gateway_order_id=? WHERE id=?', 'order_B', invs[1].id);
  const bad = await call('POST', `/guest/invoices/${invs[0].id}/razorpay-verify`, k, { razorpay_order_id: 'order_A', razorpay_payment_id: 'pay_1', razorpay_signature: 'f'.repeat(64) });
  assert.equal(bad.status, 400);
  const sig = crypto.createHmac('sha256', 'test_secret').update('order_A|pay_1').digest('hex');
  const ok = await call('POST', `/guest/invoices/${invs[0].id}/razorpay-verify`, k, { razorpay_order_id: 'order_A', razorpay_payment_id: 'pay_1', razorpay_signature: sig });
  assert.equal(ok.status, 200);
  assert.equal((await one('SELECT status, method FROM invoices WHERE id=?', invs[0].id)).method, 'Razorpay');

  const payload = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_2', order_id: 'order_B' } } } });
  const hook = (sig) => fetch(base + '/webhooks/razorpay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': sig }, body: payload });
  assert.equal((await hook('bad')).status, 400);
  assert.equal((await one('SELECT status FROM invoices WHERE id=?', invs[1].id)).status, 'due');
  assert.equal((await hook(crypto.createHmac('sha256', 'hook_secret').update(payload).digest('hex'))).status, 200);
  assert.equal((await one('SELECT status FROM invoices WHERE id=?', invs[1].id)).status, 'paid');
});

test('documents: real file types only, private to guest and their owner', async () => {
  const g = await login('guest@demo.com', 'guest123'), o = await login('owner@demo.com', 'owner123'), o2 = await login('other@x.com', 'secret1');
  const fake = await call('POST', '/guest/documents', g, { doc_type: 'Aadhaar card', filename: 'evil.pdf', data: Buffer.from('<script>alert(1)</script>').toString('base64') });
  assert.equal(fake.status, 400);
  const pdf = Buffer.from('%PDF-1.4\n%test\n');
  const up = await call('POST', '/guest/documents', g, { doc_type: 'Aadhaar card', filename: 'aadhaar.pdf', data: pdf.toString('base64') });
  assert.equal(up.status, 200);
  const get = (t) => fetch(`${base}/documents/${up.body.id}/file`, { headers: { Authorization: 'Bearer ' + t } });
  assert.equal((await get(g)).status, 200);
  const r = await get(o); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal((await get(o2)).status, 404);
  assert.equal((await call('PUT', `/owner/documents/${up.body.id}`, o, { status: 'verified' })).status, 200);
  assert.equal((await call('DELETE', `/guest/documents/${up.body.id}`, g)).status, 400);
});

test('agreement must be signed with the guest\'s exact name', async () => {
  const g = await login('guest@demo.com', 'guest123');
  assert.equal((await call('POST', '/guest/agreement/accept', g, { signed_name: 'Someone', agree: true })).status, 400);
  assert.equal((await call('POST', '/guest/agreement/accept', g, { signed_name: 'demo guest', agree: true })).status, 200);
  assert.ok((await one(`SELECT agreement_accepted_at FROM tenancies WHERE guest_id=(SELECT id FROM users WHERE email='guest@demo.com')`)).agreement_accepted_at);
});

test('food: skip meals from tomorrow only; headcount reflects skips', async () => {
  const g = await login('guest@demo.com', 'guest123'), o = await login('owner@demo.com', 'owner123');
  assert.equal((await call('POST', '/guest/food/skip', g, { date: today(), meal: 'lunch', skip: true })).status, 400);
  const tm = addDays(today(), 1);
  const before = (await call('GET', `/owner/properties/1/meals?date=${tm}`, o)).body.meals.find(m => m.meal === 'dinner').eating;
  assert.equal((await call('POST', '/guest/food/skip', g, { date: tm, meal: 'dinner', skip: true })).status, 200);
  const after = (await call('GET', `/owner/properties/1/meals?date=${tm}`, o)).body.meals.find(m => m.meal === 'dinner');
  assert.equal(after.eating, before - 1);
  assert.ok(after.skipping[0].startsWith('Demo Guest'));
});

test('visitors: guest pre-registers, owner checks in and out', async () => {
  const g = await login('guest@demo.com', 'guest123'), o = await login('owner@demo.com', 'owner123');
  const v = await call('POST', '/guest/visitors', g, { visitor_name: 'Mom', expected_on: today() });
  assert.equal((await call('POST', `/owner/visitors/${v.body.id}/checkout`, o)).status, 400);
  assert.equal((await call('POST', `/owner/visitors/${v.body.id}/checkin`, o)).status, 200);
  assert.equal((await call('POST', `/owner/visitors/${v.body.id}/checkout`, o)).status, 200);
  assert.equal((await one('SELECT status FROM visitors WHERE id=?', v.body.id)).status, 'out');
});

test('move-out: dues adjusted from deposit, deductions applied, refund computed', async () => {
  const o = await login('owner@demo.com', 'owner123');
  const t = await one(`SELECT t.* FROM tenancies t JOIN users u ON u.id=t.guest_id WHERE u.email='arjun@demo.com'`);
  const s = (await call('GET', `/owner/tenancies/${t.id}/settlement`, o)).body;
  const r = await call('POST', `/owner/tenancies/${t.id}/vacate`, o, { deductions: 1500, deduction_note: 'Broken chair', adjust_dues: true });
  assert.equal(r.body.refund, t.deposit - 1500 - s.dues);
  assert.equal((await one('SELECT COUNT(*) c FROM invoices WHERE tenancy_id=? AND status!=?', t.id, 'paid')).c, 0);
  assert.equal((await one('SELECT status FROM tenancies WHERE id=?', t.id)).status, 'ended');
});

test('staff salary is recorded as an expense; reports add up', async () => {
  const o = await login('owner@demo.com', 'owner123');
  const staff = (await call('GET', '/owner/staff', o)).body;
  const before = (await one(`SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE substr(date,1,7)=?`, thisMonth())).s;
  await call('POST', `/owner/staff/${staff[0].id}/pay`, o, {});
  const rep = (await call('GET', '/owner/reports?months=6', o)).body;
  const cur = rep.series.at(-1);
  assert.equal(cur.expenses, before + staff[0].salary);
  assert.equal(cur.profit, cur.income - cur.expenses);
  assert.equal(rep.series.length, 6);
});

test('notice to vacate shows on owner side', async () => {
  const g = await login('guest@demo.com', 'guest123'), o = await login('owner@demo.com', 'owner123');
  assert.equal((await call('POST', '/guest/notice-to-vacate', g, { planned_exit_date: addDays(today(), 10) })).body.short, true);
  const d = (await call('GET', '/owner/dashboard', o)).body;
  assert.equal(d.leaving[0].name, 'Demo Guest');
});

test('a waived late fee stays waived when the daily job runs again', async () => {
  const o = await login('owner@demo.com', 'owner123');
  const inv = await one(`SELECT i.* FROM invoices i JOIN invoice_items it ON it.invoice_id=i.id WHERE it.kind='late_fee' AND it.amount>0 AND i.status='due' LIMIT 1`);
  const item = await one(`SELECT * FROM invoice_items WHERE invoice_id=? AND kind='late_fee'`, inv.id);
  assert.equal((await call('DELETE', `/owner/invoice-items/${item.id}`, o)).status, 200);
  await billing.applyLateFees(addDays(inv.due_date, 40));
  const fees = await q(`SELECT amount FROM invoice_items WHERE invoice_id=? AND kind='late_fee'`, inv.id);
  assert.deepEqual(fees.map(f => f.amount), [0]);
});

test('reminders missed while the server slept are sent once when it wakes', async () => {
  const inv = await one(`SELECT * FROM invoices WHERE status='due' AND is_rent=1 ORDER BY id DESC LIMIT 1`);
  const key = (k) => one('SELECT COUNT(*) c FROM notifications WHERE dedupe_key=?', `remind:${inv.id}:${k}`);
  await billing.sendReminders(addDays(inv.due_date, 7));   // never ran on day 3 or 6 → the "overdue 6" reminder goes out now
  assert.equal((await key('od6')).c, 1);
  await billing.sendReminders(addDays(inv.due_date, 8));   // same milestone: nothing new
  assert.equal((await key('od6')).c, 1);
  assert.equal(billing.reminderMilestone(2)[0], 'pre3');
  assert.equal(billing.reminderMilestone(-1)[0], 'due');
  assert.equal(billing.reminderMilestone(-13)[0], 'od12');
});

test('uploaded documents are stored in the database and returned byte-for-byte', async () => {
  const g = await login('guest@demo.com', 'guest123');
  const png = fs.readFileSync(path.join(__dirname, '..', 'public', 'icons', 'icon-192.png'));
  const up = await call('POST', '/guest/documents', g, { doc_type: 'Photo', filename: 'me.png', data: 'data:image/png;base64,' + png.toString('base64') });
  const res = await fetch(`${base}/documents/${up.body.id}/file`, { headers: { Authorization: 'Bearer ' + g } });
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(png));
});

test('health check responds and unknown ids are rejected cleanly', async () => {
  assert.deepEqual((await call('GET', '/health')).body, { ok: true });
  const o = await login('owner@demo.com', 'owner123');
  assert.equal((await call('GET', '/owner/properties/abc/rooms', o)).status, 404);
  assert.equal((await call('GET', '/agreement/1%20OR%201=1', o)).status, 404);
});
