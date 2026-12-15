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

// ======================= v3 features =======================
const png = () => fs.readFileSync(path.join(__dirname, '..', 'public', 'icons', 'icon-192.png'));

test('public listing: hidden until listed, shows vacancy, enquiry becomes a lead (spam trap works)', async () => {
  const o = await login('owner@demo.com', 'owner123');
  assert.equal((await call('GET', '/public/listing/sunrise-pg')).status, 200);          // demo property is published
  assert.equal((await call('PUT', '/owner/properties/1', o, { listed: false })).status, 200);
  assert.equal((await call('GET', '/public/listing/sunrise-pg')).status, 404);          // unpublished → hidden
  const websiteBefore = (await call('GET', '/owner/leads', o)).body.items.filter(x => x.source === 'website').length;
  const pr = await call('PUT', '/owner/properties/1', o, { listed: true, slug: 'Sunrise PG!', description: 'Near metro', amenities: 'WiFi, AC, Meals' });
  assert.equal(pr.status, 200);
  assert.equal((await call('POST', '/owner/properties/1/photos', o, { data: png().toString('base64') })).status, 200);
  const l = await call('GET', '/public/listing/sunrise-pg');
  assert.equal(l.status, 200);
  assert.ok(l.body.rooms.some(r => r.vacant_beds > 0));
  assert.equal(l.body.photos.length, 1);
  assert.equal(l.body.owner_name, 'Demo Owner');
  assert.ok(!('house_rules' in l.body) || typeof l.body.house_rules === 'string');
  const ph = await fetch(`${base}/public/photos/${l.body.photos[0]}`);
  assert.equal(ph.headers.get('content-type'), 'image/png');
  assert.equal((await call('POST', '/public/listing/sunrise-pg/enquiry', null, { name: 'X', phone: '12' })).status, 400);
  await call('POST', '/public/listing/sunrise-pg/enquiry', null, { name: 'Bot', phone: '9999999999', website: 'spam.example' });
  assert.equal((await call('POST', '/public/listing/sunrise-pg/enquiry', null, { name: 'Neha Kapoor', phone: '98111 22233', room_pref: '2-sharing AC', move_in_date: addDays(today(), 10) })).status, 200);
  const leads = (await call('GET', '/owner/leads', o)).body.items;
  assert.equal(leads.filter(x => x.source === 'website').length, websiteBefore + 1);   // spam-trap submission was dropped
  assert.equal(leads[0].name, 'Neha Kapoor');
  // another owner cannot take the slug
  const o2 = await login('other@x.com', 'secret1');
  const clash = await call('POST', '/owner/properties', o2, { name: 'Copy', listed: true, slug: 'sunrise-pg' });
  assert.equal(clash.status, 400);
});

test('booking a lead: advance recorded as paid and deducted from first rent; food charge billed; lead marked booked', async () => {
  const o = await login('owner@demo.com', 'owner123');
  const lead = (await call('GET', '/owner/leads', o)).body.items.find(x => x.name === 'Neha Kapoor');
  const room = (await call('GET', '/owner/properties/1/rooms', o)).body.find(r => r.occupants.length < r.capacity);
  const r = await call('POST', '/owner/guests', o, { name: 'Neha Kapoor', email: 'neha@x.com', phone: '9811122233', room_id: room.id, start_date: today(),
    rent: 9000, deposit: 18000, food_charge: 2500, agreement_months: 11, advance: 3000, advance_method: 'UPI', advance_ref: 'UTR42', lead_id: lead.id });
  assert.equal(r.status, 200);
  const invs = await q('SELECT * FROM invoices WHERE tenancy_id=? ORDER BY id', r.body.tenancy_id);
  const rentInv = invs.find(i => i.is_rent === 1), adv = invs.find(i => i.is_rent === 0);
  assert.equal(rentInv.amount, 9000 + 2500 - 3000);
  assert.equal(adv.status, 'paid'); assert.equal(adv.amount, 3000); assert.equal(adv.payment_ref, 'UTR42');
  assert.equal((await one('SELECT status, guest_id FROM leads WHERE id=?', lead.id)).status, 'booked');
  const t = await one('SELECT agreement_end FROM tenancies WHERE id=?', r.body.tenancy_id);
  const end = new Date(today() + 'T00:00:00'); end.setMonth(end.getMonth() + 11);
  assert.equal(t.agreement_end, addDays(require('../lib/util').ymd(end), -1));   // 11-month agreement ends the day before
});

test('team access: a warden sees only what they are given; money hidden; owner-only areas blocked', async () => {
  const o = await login('owner@demo.com', 'owner123');
  const staff = (await call('GET', '/owner/staff', o)).body.find(s => s.role === 'Security guard');
  const g = await call('POST', `/owner/team/${staff.id}`, o, { email: 'ramesh@x.com', permissions: ['gate', 'tasks', 'bogus'] });
  assert.ok(g.body.tempPassword);
  const w = await login('ramesh@x.com', g.body.tempPassword);
  const me = (await call('GET', '/me', w)).body;
  assert.equal(me.role, 'staff'); assert.deepEqual(me.perms, ['gate', 'tasks']); assert.equal(me.brand.owner_id, 1);
  const d = (await call('GET', '/owner/dashboard', w)).body;
  assert.equal(d.collected, null); assert.equal(d.showMoney, false);
  assert.equal((await call('GET', '/owner/invoices', w)).status, 403);
  assert.equal((await call('GET', '/owner/reports', w)).status, 403);
  assert.equal((await call('GET', '/owner/team', w)).status, 403);
  assert.equal((await call('PUT', '/owner/branding', w, { brand_name: 'Hacked' })).status, 403);
  assert.equal((await call('POST', '/owner/properties', w, { name: 'X' })).status, 403);
  assert.equal((await call('GET', '/owner/visitors', w)).status, 200);
  assert.equal((await call('GET', '/agreement/1', w)).status, 404);           // no guests access
  // access removed → session ends and password stops working
  assert.equal((await call('DELETE', `/owner/team/${staff.id}`, o)).status, 200);
  assert.equal((await call('GET', '/owner/visitors', w)).status, 401);
  assert.equal((await call('POST', '/login', null, { email: 'ramesh@x.com', password: g.body.tempPassword })).status, 401);
});

test('leave request: approval marks leave on the roll call and cancels meals; outpass needs no meal change', async () => {
  const gTok = await login('guest@demo.com', 'guest123'), o = await login('owner@demo.com', 'owner123');
  const from = addDays(today(), 2), to = addDays(today(), 4);
  assert.equal((await call('POST', '/guest/outpasses', gTok, { kind: 'leave', from_date: addDays(today(), -1), to_date: to })).status, 400);
  const lv = await call('POST', '/guest/outpasses', gTok, { kind: 'leave', from_date: from, to_date: to, reason: 'Going home' });
  assert.equal((await call('POST', `/owner/outpasses/${lv.body.id}/approve`, o, { note: 'Ok' })).status, 200);
  assert.equal((await call('POST', `/owner/outpasses/${lv.body.id}/approve`, o)).status, 400);
  const gid = (await one(`SELECT id FROM users WHERE email='guest@demo.com'`)).id;
  assert.equal((await one('SELECT COUNT(*) c FROM meal_skips WHERE guest_id=? AND date BETWEEN ? AND ?', gid, from, to)).c, 9);
  const roll = (await call('GET', `/owner/attendance?property_id=1&date=${from}`, o)).body.guests.find(x => x.guest_id === gid);
  assert.equal(roll.status, 'leave'); assert.equal(roll.away, 'leave');
  // roll call: only for today/past and only own guests
  assert.equal((await call('POST', '/owner/attendance', o, { property_id: 1, date: addDays(today(), 1), marks: [] })).status, 400);
  const saved = await call('POST', '/owner/attendance', o, { property_id: 1, date: today(), marks: [{ guest_id: gid, status: 'present' }, { guest_id: 999999, status: 'present' }] });
  assert.equal(saved.body.saved, 1);
});

test('tasks: linked complaint resolves when done; repeating maintenance schedules the next one', async () => {
  const o = await login('owner@demo.com', 'owner123'), gTok = await login('guest@demo.com', 'guest123');
  const c = await call('POST', '/guest/complaints', gTok, { category: 'Plumbing', description: 'Leaking tap' });
  const staff = (await call('GET', '/owner/staff', o)).body[0];
  const t = await call('POST', '/owner/tasks', o, { title: 'Fix tap', complaint_id: c.body.id, staff_id: staff.id, due_date: today() });
  assert.equal((await one('SELECT status FROM complaints WHERE id=?', c.body.id)).status, 'in_progress');
  assert.equal((await call('POST', `/guest/complaints/${c.body.id}/rate`, gTok, { rating: 5 })).status, 400);   // not resolved yet
  await call('PUT', `/owner/tasks/${t.body.id}`, o, { status: 'done' });
  assert.equal((await one('SELECT status FROM complaints WHERE id=?', c.body.id)).status, 'resolved');
  assert.equal((await call('POST', `/guest/complaints/${c.body.id}/rate`, gTok, { rating: 4, comment: 'Quick' })).status, 200);
  const ac = await call('POST', '/owner/tasks', o, { title: 'AC servicing', property_id: 1, due_date: today(), repeat_days: 90 });
  const done = await call('PUT', `/owner/tasks/${ac.body.id}`, o, { status: 'done' });
  assert.ok(done.body.next);
  assert.equal((await one('SELECT due_date FROM tasks WHERE id=?', done.body.next)).due_date, addDays(today(), 90));
  const fb = (await call('GET', '/owner/feedback', o)).body;
  assert.equal(+fb.complaints.rating, 4);
});

test('renewal resets the signature; drawn signature is stored and visible to owner only', async () => {
  const o = await login('owner@demo.com', 'owner123'), gTok = await login('guest@demo.com', 'guest123');
  const t = await one(`SELECT t.id FROM tenancies t JOIN users u ON u.id=t.guest_id WHERE u.email='guest@demo.com'`);
  assert.equal((await call('POST', `/owner/tenancies/${t.id}/renew`, o, { agreement_end: addDays(today(), 330), rent: 9000 })).status, 200);
  assert.equal((await one('SELECT agreement_accepted_at, rent FROM tenancies WHERE id=?', t.id)).agreement_accepted_at, null);
  assert.equal((await call('POST', '/guest/agreement/accept', gTok, { signed_name: 'Demo Guest', agree: true, signature: 'data:image/png;base64,' + Buffer.from('nope').toString('base64') })).status, 400);
  assert.equal((await call('POST', '/guest/agreement/accept', gTok, { signed_name: 'Demo Guest', agree: true, signature: 'data:image/png;base64,' + png().toString('base64') })).status, 200);
  const ag = (await call('GET', `/agreement/${t.id}`, o)).body;
  assert.equal(ag.has_signature, true); assert.ok(!('signature' in ag));
  const sig = await fetch(`${base}/agreement/${t.id}/signature`, { headers: { Authorization: 'Bearer ' + o } });
  assert.ok(Buffer.from(await sig.arrayBuffer()).equals(png()));
  const o2 = await login('other@x.com', 'secret1');
  assert.equal((await fetch(`${base}/agreement/${t.id}/signature`, { headers: { Authorization: 'Bearer ' + o2 } })).status, 404);
});

test('feedback: one per month (updates), averages for the owner', async () => {
  const gTok = await login('guest@demo.com', 'guest123'), o = await login('owner@demo.com', 'owner123');
  assert.equal((await call('POST', '/guest/feedback', gTok, { overall: 9 })).status, 400);
  await call('POST', '/guest/feedback', gTok, { overall: 3, food: 2, cleanliness: 4, comment: 'Food is bland' });
  await call('POST', '/guest/feedback', gTok, { overall: 4, food: 3, cleanliness: 5, wifi: 2 });
  const fb = (await call('GET', '/owner/feedback', o)).body;
  const mine = fb.recent.filter(x => x.guest_name === 'Demo Guest');
  assert.equal(mine.length, 1);                                   // second submission updated the first
  assert.equal(mine[0].overall, 4); assert.equal(mine[0].wifi, 2);
  assert.equal(fb.avg.n, 3);                                      // + 2 seeded ratings from last month
});

test('branding: owner sets name, colour and logo; guests see it; logo is public', async () => {
  const o = await login('owner@demo.com', 'owner123'), gTok = await login('guest@demo.com', 'guest123');
  assert.equal((await call('PUT', '/owner/branding', o, { brand_name: 'Sunrise Living', brand_color: '#0a7d5a', logo: png().toString('base64') })).status, 200);
  const b = (await call('GET', '/me', gTok)).body.brand;
  assert.equal(b.brand_name, 'Sunrise Living'); assert.equal(b.brand_color, '#0a7d5a'); assert.equal(b.has_logo, true);
  assert.equal((await fetch(`${base}/public/logo/${b.owner_id}`)).headers.get('content-type'), 'image/png');
  assert.equal((await call('PUT', '/owner/branding', o, { brand_color: 'red;}body{display:none' })).status, 200);
  assert.equal((await call('GET', '/owner/branding', o)).body.brand_color, null);
});

test('accountant export: CSV of bills, payments and expenses with formula injection neutralised', async () => {
  const o = await login('owner@demo.com', 'owner123');
  await call('POST', '/owner/expenses', o, { category: 'Other', amount: 100, note: '=HYPERLINK("http://x")', date: today() });
  const get = async (k) => { const r = await fetch(`${base}/owner/export/${k}?from=${addDays(today(), -400)}&to=${today()}`, { headers: { Authorization: 'Bearer ' + o } }); return [r, await r.text()]; };
  const [r1, bills] = await get('invoices');
  assert.match(r1.headers.get('content-disposition'), /attachment; filename="bills-/);
  assert.ok(bills.includes('Bill no,For month'));
  const [, pays] = await get('payments');
  assert.ok(pays.split('\r\n').length > 10);
  const [, exp] = await get('expenses');
  assert.ok(exp.includes(`"'=HYPERLINK(""http://x"")"`));
  const o2 = await login('other@x.com', 'secret1');
  const [, other] = await (async () => { const r = await fetch(`${base}/owner/export/expenses`, { headers: { Authorization: 'Bearer ' + o2 } }); return [r, await r.text()]; })();
  assert.equal(other.trim().split('\r\n').length, 1);   // header only
});

test('sample data: loads into a real account, guest login works, removal leaves the owner\'s own data intact', async () => {
  await call('POST', '/register', null, { name: 'Real Owner', email: 'real-owner@x.com', password: 'secret12' });
  const o = await login('real-owner@x.com', 'secret12');
  const own = await call('POST', '/owner/properties', o, { name: 'My Real PG' });
  const ownRoom = await call('POST', `/owner/properties/${own.body.id}/rooms`, o, { room_no: 'A1', capacity: 1, rent: 5000 });
  await call('POST', '/owner/guests', o, { name: 'Real Guest', email: 'real-guest@x.com', room_id: ownRoom.body.id, start_date: today() });
  assert.equal((await call('GET', '/owner/sample', o)).body.loaded, false);
  const r = await call('POST', '/owner/sample', o, {});
  assert.equal(r.status, 200);
  assert.match(r.body.guest_login.email, /@example\.com$/);
  assert.equal((await call('POST', '/owner/sample', o, {})).status, 400);                   // only once
  const d = (await call('GET', '/owner/dashboard', o)).body;
  assert.equal(d.properties, 2); assert.equal(d.occupied, 11); assert.ok(d.collected > 0); assert.ok(d.newLeads >= 3);
  const sg = await login(r.body.guest_login.email, r.body.guest_login.password);
  assert.equal((await call('GET', '/guest/home', sg)).body.tenancy.property_name, 'Green Valley PG (sample)');
  assert.ok((await call('GET', '/owner/reports', o)).body.series.at(-2).income > 0);
  // other owners are unaffected; team members cannot load or remove samples
  assert.equal((await call('GET', '/owner/sample', await login('owner@demo.com', 'owner123'))).body.loaded, false);
  const staffList = (await call('GET', '/owner/staff', o)).body;
  const tm = await call('POST', `/owner/team/${staffList[0].id}`, o, { email: 'sample-mgr@x.com', permissions: ['guests', 'billing'] });
  const mgr = await login('sample-mgr@x.com', tm.body.tempPassword);
  assert.equal((await call('DELETE', '/owner/sample', mgr)).status, 403);
  // remove
  assert.equal((await call('DELETE', '/owner/sample', o)).status, 200);
  const after = (await call('GET', '/owner/dashboard', o)).body;
  assert.equal(after.properties, 1); assert.equal(after.occupied, 1); assert.equal(after.newLeads, 0); assert.equal(after.openTasks, 0);
  assert.equal((await call('GET', '/owner/guests', o)).body.map(g => g.name).join(), 'Real Guest');
  assert.equal((await call('GET', '/owner/staff', o)).body.length, 0);
  assert.equal((await call('GET', '/owner/expenses', o)).body.length, 0);
  assert.equal((await call('POST', '/login', null, r.body.guest_login)).status, 401);     // sample guests deleted
  assert.equal((await call('POST', '/login', null, { email: 'sample-mgr@x.com', password: tm.body.tempPassword })).status, 401);
  assert.equal((await one(`SELECT COUNT(*) c FROM users WHERE email LIKE '%@example.com'`)).c, 0);
  assert.equal((await call('DELETE', '/owner/sample', o)).status, 404);
  // can be loaded again after removal
  assert.equal((await call('POST', '/owner/sample', o, {})).status, 200);
});

test('forgot password: generic answer, one-time 30-minute link, logs out everywhere', async () => {
  const limiter = require('../lib/ratelimit'); limiter.reset();
  const sent = [];
  const notifyMod = require('../lib/notify');
  // pretend email is configured and capture the message instead of sending it
  process.env.BREVO_API_KEY = 'x'; process.env.MAIL_FROM = 'no-reply@example.com';
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).startsWith('https://api.brevo.com')) { sent.push(JSON.parse(opts.body)); return new Response('{}', { status: 201 }); }
    return realFetch(url, opts);
  };
  try {
    assert.equal(notifyMod.channels().email, true);
    await call('POST', '/register', null, { name: 'Forgetful Owner', email: 'forget@x.com', password: 'oldpass1' });
    const oldTok = await login('forget@x.com', 'oldpass1');
    // unknown email gets the same answer and no email
    const unknown = await call('POST', '/forgot', null, { email: 'nobody@x.com' });
    assert.equal(unknown.status, 200); assert.equal(sent.length, 0);
    assert.equal((await call('POST', '/forgot', null, { email: 'FORGET@x.com' })).status, 200);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(sent.length, 1); assert.equal(sent[0].to[0].email, 'forget@x.com');
    const token = sent[0].textContent.match(/reset\?token=([a-f0-9]{64})/)[1];
    // token is stored hashed, never in plain text
    assert.equal((await one('SELECT COUNT(*) c FROM password_resets WHERE token_hash=?', token)).c, 0);
    assert.equal((await call('POST', '/reset', null, { token, password: '123' })).status, 400);
    assert.equal((await call('POST', '/reset', null, { token: 'f'.repeat(64), password: 'newpass1' })).status, 400);
    assert.equal((await call('POST', '/reset', null, { token, password: 'newpass1' })).status, 200);
    assert.equal((await call('POST', '/reset', null, { token, password: 'again123' })).status, 400);   // single use
    assert.equal((await call('GET', '/me', oldTok)).status, 401);                                     // old sessions ended
    assert.equal((await call('POST', '/login', null, { email: 'forget@x.com', password: 'oldpass1' })).status, 401);
    assert.ok(await login('forget@x.com', 'newpass1'));
    // an expired link is refused
    await call('POST', '/forgot', null, { email: 'forget@x.com' }); await new Promise(r => setTimeout(r, 50));
    const t2 = sent[1].textContent.match(/token=([a-f0-9]{64})/)[1];
    await run(`UPDATE password_resets SET expires_at='2000-01-01 00:00:00' WHERE used_at IS NULL`);
    assert.equal((await call('POST', '/reset', null, { token: t2, password: 'newpass2' })).status, 400);
  } finally { global.fetch = realFetch; delete process.env.BREVO_API_KEY; delete process.env.MAIL_FROM; limiter.reset(); }
});

test('login is rate limited after repeated wrong passwords', async () => {
  const limiter = require('../lib/ratelimit'); limiter.reset();
  for (let i = 0; i < 8; i++) assert.equal((await call('POST', '/login', null, { email: 'owner@demo.com', password: 'wrong' })).status, 401);
  assert.equal((await call('POST', '/login', null, { email: 'owner@demo.com', password: 'owner123' })).status, 429);
  limiter.reset();
  assert.equal((await call('POST', '/login', null, { email: 'owner@demo.com', password: 'owner123' })).status, 200);
});

test('owner resets a guest or team password; others cannot; old sessions end', async () => {
  require('../lib/ratelimit').reset();
  const o = await login('owner@demo.com', 'owner123');
  const gTok = await login('guest@demo.com', 'guest123');
  const gid = (await one(`SELECT id FROM users WHERE email='guest@demo.com'`)).id;
  // another owner cannot reset this guest
  await call('POST', '/register', null, { name: 'Other', email: 'other-owner@x.com', password: 'secret1' });
  const other = await login('other-owner@x.com', 'secret1');
  assert.equal((await call('POST', `/owner/guests/${gid}/reset-password`, other)).status, 404);
  assert.equal((await call('POST', `/owner/guests/${gid}/reset-password`, gTok)).status, 403);
  const r = await call('POST', `/owner/guests/${gid}/reset-password`, o);
  assert.equal(r.status, 200); assert.equal(r.body.email, 'guest@demo.com');
  assert.equal((await call('GET', '/me', gTok)).status, 401);
  assert.ok(await login('guest@demo.com', r.body.tempPassword));
  await run(`UPDATE users SET password_hash=? WHERE id=?`, require('../db').hashPassword('guest123'), gid);
  // team member
  const staff = (await call('GET', '/owner/staff', o)).body.find(s => s.role !== 'Security guard');
  assert.equal((await call('POST', `/owner/team/${staff.id}/reset-password`, o)).status, 404);   // no login yet
  assert.equal((await call('POST', `/owner/team/${staff.id}`, o, { email: 'cook-login@x.com', permissions: ['food'] })).status, 200);
  const t = await call('POST', `/owner/team/${staff.id}/reset-password`, o);
  assert.equal(t.status, 200);
  assert.ok(await login(t.body.email, t.body.tempPassword));
  assert.equal((await call('POST', `/owner/team/${staff.id}/reset-password`, other)).status, 404);
});

test('change password logs out other devices but keeps this one; sessions expire', async () => {
  require('../lib/ratelimit').reset();
  await call('POST', '/register', null, { name: 'Two Phones', email: 'twophones@x.com', password: 'first11' });
  const a = await login('twophones@x.com', 'first11'), b = await login('twophones@x.com', 'first11');
  assert.equal((await call('POST', '/change-password', a, { current: 'first11', next: 'second22' })).status, 200);
  assert.equal((await call('GET', '/me', a)).status, 200);
  assert.equal((await call('GET', '/me', b)).status, 401);
  await run(`UPDATE sessions SET created_at='2001-01-01 00:00:00' WHERE token=?`, a);
  assert.equal((await call('GET', '/me', a)).status, 401);
  // registration validates the email
  assert.equal((await call('POST', '/register', null, { name: 'Bad', email: 'not-an-email', password: 'secret1' })).status, 400);
});

test('input guard: bad dates and huge text are refused', async () => {
  require('../lib/ratelimit').reset();
  const g = await login('guest@demo.com', 'guest123');
  assert.equal((await call('POST', '/guest/notice-to-vacate', g, { planned_exit_date: 'zzzz' })).status, 400);
  assert.equal((await call('POST', '/guest/notice-to-vacate', g, { planned_exit_date: '2099-02-30' })).status, 400);
  assert.equal((await call('POST', '/guest/complaints', g, { category: 'Wi-Fi', description: 'x'.repeat(6000) })).status, 400);
  assert.equal((await call('POST', '/guest/visitors', g, { visitor_name: 'Mum', expected_on: 'tomorrow' })).status, 400);
  const o = await login('owner@demo.com', 'owner123');
  assert.equal((await call('POST', '/owner/invoices/generate', o, { month: '2026-13' })).status, 400);
});
