const express = require('express');
const crypto = require('crypto');
const { hashPassword } = require('../db');
const { q, one, run, insert, NOW, today, thisMonth, addDays, monthLabel, inr, ymd, tx } = require('../lib/util');
const { fail, auth, ownerGuard, ownedProperty, ownedRoom, ownedTenancy, ownedInvoice, ownedGuest, activeTenancy } = require('../lib/access');
const billing = require('../lib/billing');
const { notify } = require('../lib/notify');

const r = express.Router();
r.use(auth('owner'), ownerGuard);

const P_JOIN = 'JOIN tenancies t ON t.id=i.tenancy_id JOIN rooms rm ON rm.id=t.room_id JOIN properties p ON p.id=rm.property_id';
const MEALS = ['breakfast', 'lunch', 'dinner'];
const int = (v, d = 0) => Number.isFinite(+v) && v !== '' && v != null ? Math.round(+v) : d;
const guestsOfProperty = async (pid) => (await q(`SELECT t.guest_id FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE r.property_id=? AND t.status='active'`, pid)).map(x => x.guest_id);

// ===================== dashboard =====================
r.get('/dashboard', async (req, res) => {
  const oid = req.ownerId, m = thisMonth();
  const beds = (await one(`SELECT COALESCE(SUM(capacity),0) total FROM rooms r JOIN properties p ON p.id=r.property_id WHERE p.owner_id=?`, oid)).total;
  const occupied = (await one(`SELECT COUNT(*) c FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE p.owner_id=? AND t.status='active'`, oid)).c;
  const money = await one(`SELECT COALESCE(SUM(CASE WHEN i.status='paid' THEN i.amount END),0) collected,
      COALESCE(SUM(CASE WHEN i.status!='paid' THEN i.amount END),0) pending FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.month=?`, oid, m);
  const overdue = await one(`SELECT COALESCE(SUM(i.amount),0) amt, COUNT(*) c FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.status!='paid' AND i.due_date < ?`, oid, today());
  const expenses = (await one(`SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE owner_id=? AND substr(date,1,7)=?`, oid, m)).s;
  const openComplaints = (await one(`SELECT COUNT(*) c FROM complaints c JOIN properties p ON p.id=c.property_id WHERE p.owner_id=? AND c.status!='resolved'`, oid)).c;
  const pendingDocs = (await one(`SELECT COUNT(*) c FROM documents d WHERE d.status='pending' AND d.guest_id IN (
      SELECT t.guest_id FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE p.owner_id=?)`, oid)).c;
  const leaving = await q(`SELECT u.name, t.planned_exit_date, r.room_no FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
      WHERE p.owner_id=? AND t.status='active' AND t.planned_exit_date IS NOT NULL ORDER BY t.planned_exit_date`, oid);
  const visitorsIn = (await one(`SELECT COUNT(*) c FROM visitors v JOIN properties p ON p.id=v.property_id WHERE p.owner_id=? AND v.status='in'`, oid)).c;
  const visitorsExpected = (await one(`SELECT COUNT(*) c FROM visitors v JOIN properties p ON p.id=v.property_id WHERE p.owner_id=? AND v.status='expected' AND v.expected_on<=?`, oid, today())).c;
  const tomorrow = addDays(today(), 1);
  const meals = Object.fromEntries(await Promise.all(MEALS.map(async meal => [meal, (await one(`SELECT COUNT(*) c FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
      WHERE p.owner_id=? AND t.status='active' AND NOT EXISTS (SELECT 1 FROM meal_skips s WHERE s.guest_id=t.guest_id AND s.date=? AND s.meal=?)`, oid, tomorrow, meal)).c])));
  const properties = (await one('SELECT COUNT(*) c FROM properties WHERE owner_id=?', oid)).c;
  const extra = {
    newLeads: (await one(`SELECT COUNT(*) c FROM leads WHERE owner_id=? AND status IN ('new','contacted','visit')`, oid)).c,
    openTasks: (await one(`SELECT COUNT(*) c FROM tasks WHERE owner_id=? AND status!='done'`, oid)).c,
    overdueTasks: (await one(`SELECT COUNT(*) c FROM tasks WHERE owner_id=? AND status!='done' AND due_date < ?`, oid, today())).c,
    pendingOutpasses: (await one(`SELECT COUNT(*) c FROM outpasses o JOIN properties p ON p.id=o.property_id WHERE p.owner_id=? AND o.status='pending'`, oid)).c,
    renewals: await q(`SELECT u.name, r.room_no, t.agreement_end FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
      WHERE p.owner_id=? AND t.status='active' AND t.agreement_end IS NOT NULL AND t.agreement_end <= ? ORDER BY t.agreement_end`, oid, addDays(today(), 30)),
  };
  const showMoney = req.can('billing') || req.can('reports');
  const hidden = showMoney ? {} : { collected: null, pending: null, overdue: { amt: null, c: overdue.c }, expenses: null };
  res.json({ ...extra, showMoney, month: m, beds, occupied, vacant: beds - occupied, ...money, overdue, expenses, openComplaints, pendingDocs, leaving,
    visitorsIn, visitorsExpected, meals, tomorrow, properties , ...hidden });
});

// ===================== properties & rooms =====================
const PROP_FIELDS = ['name', 'address', 'city', 'upi_id', 'due_day', 'auto_invoice', 'late_fee_type', 'late_fee_amount', 'late_fee_cap', 'grace_days', 'electricity_rate', 'notice_period_days', 'house_rules',
  'slug', 'listed', 'description', 'amenities', 'contact_phone', 'gender'];
const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
const slugify = (v) => String(v || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const slugTaken = (e, res) => { if (e.code === '23505') { fail(res, 400, 'That listing web address is already taken — choose another'); return true; } return false; };
function propValues(b) {
  return {
    name: b.name, address: b.address || '', city: b.city || '', upi_id: b.upi_id || '',
    due_day: Math.min(28, Math.max(1, int(b.due_day, 5))), auto_invoice: b.auto_invoice === false || b.auto_invoice === '0' || b.auto_invoice === 0 ? 0 : 1,
    late_fee_type: ['none', 'flat', 'per_day'].includes(b.late_fee_type) ? b.late_fee_type : 'none',
    late_fee_amount: Math.max(0, int(b.late_fee_amount)), late_fee_cap: Math.max(0, int(b.late_fee_cap)), grace_days: Math.max(0, int(b.grace_days)),
    electricity_rate: Math.max(0, +b.electricity_rate || 0), notice_period_days: Math.max(0, int(b.notice_period_days, 30)), house_rules: b.house_rules || '',
    slug: slugify(b.slug || (truthy(b.listed) ? b.name : '')) || null, listed: truthy(b.listed) ? 1 : 0,
    description: b.description || '', amenities: b.amenities || '', contact_phone: b.contact_phone || '',
    gender: ['any', 'boys', 'girls', 'co-living'].includes(b.gender) ? b.gender : 'any',
  };
}
r.get('/properties', async (req, res) => {
  res.json(await q(`SELECT p.*, (SELECT COUNT(*) FROM rooms WHERE property_id=p.id) rooms,
      (SELECT COALESCE(SUM(capacity),0) FROM rooms WHERE property_id=p.id) beds,
      (SELECT COUNT(*) FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE r.property_id=p.id AND t.status='active') occupied
    FROM properties p WHERE owner_id=? ORDER BY p.id`, req.ownerId));
});
r.post('/properties', async (req, res) => {
  if (!req.body?.name) return fail(res, 400, 'Property name is required');
  const v = propValues(req.body);
  try {
    const id = await insert(`INSERT INTO properties (owner_id,${PROP_FIELDS.join(',')}) VALUES (?,${PROP_FIELDS.map(() => '?').join(',')})`, req.ownerId, ...PROP_FIELDS.map(f => v[f]));
    res.json({ id });
  } catch (e) { if (!slugTaken(e, res)) throw e; }
});
r.put('/properties/:id', async (req, res) => {
  const p = await ownedProperty(req.ownerId, req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  const v = propValues({ ...p, ...req.body });
  try { await run(`UPDATE properties SET ${PROP_FIELDS.map(f => f + '=?').join(',')} WHERE id=?`, ...PROP_FIELDS.map(f => v[f]), p.id); }
  catch (e) { if (slugTaken(e, res)) return; throw e; }
  res.json({ ok: true });
});

r.get('/properties/:id/rooms', async (req, res) => {
  if (!await ownedProperty(req.ownerId, req.params.id)) return fail(res, 404, 'Not found');
  const rooms = await q('SELECT * FROM rooms WHERE property_id=? ORDER BY room_no', req.params.id);
  const occ = await q(`SELECT t.id tenancy_id, t.room_id, u.name, u.phone FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id WHERE r.property_id=? AND t.status='active'`, req.params.id);
  res.json(rooms.map(rm => ({ ...rm, occupants: occ.filter(o => o.room_id === rm.id) })));
});
r.post('/properties/:id/rooms', async (req, res) => {
  if (!await ownedProperty(req.ownerId, req.params.id)) return fail(res, 404, 'Not found');
  const { room_no, capacity, rent, room_type } = req.body || {};
  if (!room_no || !rent) return fail(res, 400, 'Room number and rent are required');
  try {
    res.json({ id: await insert('INSERT INTO rooms (property_id,room_no,capacity,rent,room_type) VALUES (?,?,?,?,?)', req.params.id, String(room_no), int(capacity, 1) || 1, int(rent), room_type || 'Non-AC') });
  } catch { fail(res, 400, 'Room number already exists in this property'); }
});
r.put('/rooms/:id', async (req, res) => {
  const room = await ownedRoom(req.ownerId, req.params.id);
  if (!room) return fail(res, 404, 'Not found');
  const { capacity, rent, room_type } = req.body || {};
  const occ = (await one(`SELECT COUNT(*) c FROM tenancies WHERE room_id=? AND status='active'`, room.id)).c;
  if (int(capacity, room.capacity) < occ) return fail(res, 400, `Room has ${occ} guests; capacity cannot be lower`);
  await run('UPDATE rooms SET capacity=?,rent=?,room_type=? WHERE id=?', int(capacity, room.capacity), int(rent, room.rent), room_type || room.room_type, room.id);
  res.json({ ok: true });
});
r.delete('/rooms/:id', async (req, res) => {
  const room = await ownedRoom(req.ownerId, req.params.id);
  if (!room) return fail(res, 404, 'Not found');
  if (await one('SELECT 1 FROM tenancies WHERE room_id=?', room.id)) return fail(res, 400, 'Room has tenancy history and cannot be deleted');
  await run('DELETE FROM rooms WHERE id=?', room.id);
  res.json({ ok: true });
});

// ===================== guests & stays =====================
r.get('/guests', async (req, res) => {
  res.json(await q(`SELECT t.id tenancy_id, t.start_date, t.end_date, t.rent, t.deposit, t.status, t.planned_exit_date, t.notice_given_on,
      t.agreement_accepted_at, t.agreement_end, t.food_charge, t.deposit_refund, t.deposit_deductions, t.deduction_note, t.dues_adjusted,
      u.id guest_id, u.name, u.email, u.phone, r.room_no, p.name property_name, p.id property_id,
      (SELECT COALESCE(SUM(amount),0) FROM invoices WHERE tenancy_id=t.id AND status!='paid') dues,
      (SELECT COUNT(*) FROM documents WHERE guest_id=u.id AND status='verified') docs_verified,
      (SELECT COUNT(*) FROM documents WHERE guest_id=u.id AND status='pending') docs_pending
    FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE p.owner_id=? ORDER BY t.status, u.name`, req.ownerId));
});
r.post('/guests', async (req, res) => {
  const { name, email, phone, room_id, start_date, rent, deposit, password, food_charge, agreement_months, advance, advance_method, advance_ref, lead_id } = req.body || {};
  if (!name || !email || !room_id || !start_date) return fail(res, 400, 'Name, email, room and start date are required');
  const room = await ownedRoom(req.ownerId, room_id);
  if (!room) return fail(res, 404, 'Room not found');
  if ((await one(`SELECT COUNT(*) c FROM tenancies WHERE room_id=? AND status='active'`, room.id)).c >= room.capacity) return fail(res, 400, 'Room is full');
  let guest = await one('SELECT * FROM users WHERE email=?', email.toLowerCase());
  let tempPassword = null;
  if (guest) {
    if (guest.role !== 'guest') return fail(res, 400, 'This email belongs to an owner account');
    if (await activeTenancy(guest.id)) return fail(res, 400, 'This guest already has an active stay');
  } else {
    tempPassword = password || crypto.randomBytes(4).toString('hex');
    guest = { id: await insert(`INSERT INTO users (name,email,phone,password_hash,role,owner_id) VALUES (?,?,?,?,'guest',?)`,
      name, email.toLowerCase(), phone || '', hashPassword(tempPassword), req.ownerId) };
  }
  const months = Math.max(0, int(agreement_months));
  const agreementEnd = months ? addDays(ymd(new Date(new Date(start_date + 'T00:00:00').setMonth(new Date(start_date + 'T00:00:00').getMonth() + months))), -1) : null;
  const tid = await insert('INSERT INTO tenancies (guest_id,room_id,start_date,rent,deposit,food_charge,agreement_end) VALUES (?,?,?,?,?,?,?)',
    guest.id, room.id, start_date, int(rent, room.rent) || room.rent, int(deposit), Math.max(0, int(food_charge)), agreementEnd);
  await notify(guest.id, { title: 'Welcome to your new PG', body: 'Please upload your ID documents and accept your rental agreement from the Documents page.', link: '#/documents', external: false });
  if (start_date.slice(0, 7) <= thisMonth()) await billing.ensureRentInvoice(tid, start_date.slice(0, 7));
  if (int(advance) > 0) await billing.recordAdvance(tid, int(advance), advance_method, advance_ref);
  if (lead_id) await run(`UPDATE leads SET status='booked', guest_id=?, updated_at=${NOW} WHERE id=? AND owner_id=?`, guest.id, int(lead_id), req.ownerId);
  res.json({ tenancy_id: tid, tempPassword });
});
r.post('/tenancies/:id/move', async (req, res) => {
  const t = await ownedTenancy(req.ownerId, req.params.id);
  const room = await ownedRoom(req.ownerId, req.body?.room_id);
  if (!t || t.status !== 'active' || !room) return fail(res, 404, 'Not found');
  if ((await one(`SELECT COUNT(*) c FROM tenancies WHERE room_id=? AND status='active'`, room.id)).c >= room.capacity) return fail(res, 400, 'Target room is full');
  const newRent = int(req.body?.rent, t.rent);
  await run('UPDATE tenancies SET room_id=?, rent=? WHERE id=?', room.id, newRent, t.id);
  await notify(t.guest_id, { title: `Room changed to ${room.room_no}`, body: `Your rent from next bill is ${inr(newRent)}.`, link: '#/' });
  res.json({ ok: true });
});
r.put('/tenancies/:id', async (req, res) => {
  const t = await ownedTenancy(req.ownerId, req.params.id);
  if (!t) return fail(res, 404, 'Not found');
  await run('UPDATE tenancies SET rent=?, deposit=?, food_charge=?, agreement_end=? WHERE id=?', int(req.body?.rent, t.rent), int(req.body?.deposit, t.deposit),
    Math.max(0, int(req.body?.food_charge, t.food_charge)), req.body?.agreement_end === undefined ? t.agreement_end : (req.body.agreement_end || null), t.id);
  res.json({ ok: true });
});
// renewal: new end date (and optionally new rent); the guest re-signs the updated agreement
r.post('/tenancies/:id/renew', async (req, res) => {
  const t = await ownedTenancy(req.ownerId, req.params.id);
  if (!t || t.status !== 'active') return fail(res, 404, 'Active stay not found');
  const end = req.body?.agreement_end;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end || '') || end <= today()) return fail(res, 400, 'Choose a future end date');
  const rent = int(req.body?.rent, t.rent);
  await run('UPDATE tenancies SET agreement_end=?, rent=?, agreement_accepted_at=NULL, agreement_signed_name=NULL, signature=NULL WHERE id=?', end, rent, t.id);
  await notify(t.guest_id, { title: 'Your agreement has been renewed', body: `New end date ${end}, rent ${inr(rent)}/month from the next bill. Please sign the updated agreement.`, link: '#/documents' });
  res.json({ ok: true });
});


// move-out settlement: preview, then confirm
r.get('/tenancies/:id/settlement', async (req, res) => {
  const t = await ownedTenancy(req.ownerId, req.params.id);
  if (!t || t.status !== 'active') return fail(res, 404, 'Active stay not found');
  const unpaid = await q(`SELECT id, month, amount, status FROM invoices WHERE tenancy_id=? AND status!='paid' ORDER BY month`, t.id);
  res.json({ deposit: t.deposit, unpaid, dues: unpaid.reduce((s, i) => s + i.amount, 0), planned_exit_date: t.planned_exit_date });
});
r.post('/tenancies/:id/vacate', async (req, res) => {
  const t = await ownedTenancy(req.ownerId, req.params.id);
  if (!t || t.status !== 'active') return fail(res, 404, 'Active stay not found');
  const b = req.body || {};
  const deductions = Math.max(0, int(b.deductions));
  const unpaid = await q(`SELECT * FROM invoices WHERE tenancy_id=? AND status!='paid'`, t.id);
  const adjust = b.adjust_dues !== false && b.adjust_dues !== 'false';
  const duesAdjusted = adjust ? unpaid.reduce((s, i) => s + i.amount, 0) : 0;
  const refund = t.deposit - deductions - duesAdjusted;
  await tx(async (x) => {
    if (adjust) for (const i of unpaid) await x.run(`UPDATE invoices SET status='paid', method='Deposit adjustment', paid_at=${NOW} WHERE id=?`, i.id);
    await x.run(`UPDATE tenancies SET status='ended', end_date=?, deposit_deductions=?, deduction_note=?, dues_adjusted=?, deposit_refund=?, refund_method=?, refund_ref=? WHERE id=?`,
      b.end_date || today(), deductions, b.deduction_note || '', duesAdjusted, refund, b.refund_method || '', b.refund_ref || '', t.id);
  });
  const msg = refund >= 0 ? `Deposit refund: ${inr(refund)}` : `Amount still payable after deposit: ${inr(-refund)}`;
  await notify(t.guest_id, { title: 'Move-out settled', body: `Deposit ${inr(t.deposit)} − deductions ${inr(deductions)} − dues ${inr(duesAdjusted)}. ${msg}.`, link: '#/' });
  res.json({ ok: true, refund });
});

// ===================== invoices & charges =====================
r.get('/invoices', async (req, res) => {
  const { month, status, property_id } = req.query;
  let sql = `SELECT i.*, u.name guest_name, u.phone, rm.room_no, p.name property_name, t.id tenancy_id
    FROM invoices i ${P_JOIN} JOIN users u ON u.id=t.guest_id WHERE p.owner_id=?`;
  const params = [req.ownerId];
  if (month) { sql += ' AND i.month=?'; params.push(month); }
  if (status === 'overdue') { sql += ` AND i.status!='paid' AND i.due_date<?`; params.push(today()); }
  else if (status) { sql += ' AND i.status=?'; params.push(status); }
  if (property_id) { sql += ' AND p.id=?'; params.push(property_id); }
  const list = await q(sql + ' ORDER BY i.month DESC, u.name, i.is_rent DESC', ...params);
  const items = list.length ? await q(`SELECT * FROM invoice_items WHERE invoice_id IN (${list.map(() => '?').join(',')}) ORDER BY id`, ...list.map(i => i.id)) : [];
  res.json(list.map(i => ({ ...i, items: items.filter(it => it.invoice_id === i.id) })));
});
r.post('/invoices/generate', async (req, res) => {
  const month = req.body?.month || thisMonth();
  res.json({ created: await billing.generateMonth(month, { ownerId: req.ownerId }), month });
});
r.post('/invoices/:id/mark-paid', async (req, res) => {
  const inv = await ownedInvoice(req.ownerId, req.params.id);
  if (!inv) return fail(res, 404, 'Not found');
  await billing.markPaid(inv.id, { method: req.body?.method, ref: req.body?.payment_ref });
  res.json({ ok: true });
});
r.post('/invoices/:id/reject', async (req, res) => {
  const inv = await ownedInvoice(req.ownerId, req.params.id);
  if (!inv) return fail(res, 404, 'Not found');
  await run(`UPDATE invoices SET status='due', method=NULL, payment_ref=NULL WHERE id=?`, inv.id);
  await notify(inv.guest_id, { title: 'Payment not confirmed', body: `Your owner could not verify the payment of ${inr(inv.amount)} (${monthLabel(inv.month)}). Please check and try again.`, link: '#/rent' });
  res.json({ ok: true });
});
r.post('/tenancies/:id/charges', async (req, res) => {
  const t = await ownedTenancy(req.ownerId, req.params.id);
  if (!t) return fail(res, 404, 'Not found');
  const { month, description, amount } = req.body || {};
  if (!description || !int(amount)) return fail(res, 400, 'Description and amount are required');
  res.json({ invoice_id: await billing.addCharge(t.id, month || thisMonth(), 'other', description, int(amount)) });
});
r.delete('/invoice-items/:id', async (req, res) => {
  const it = await one('SELECT * FROM invoice_items WHERE id=?', req.params.id);
  const inv = it && await ownedInvoice(req.ownerId, it.invoice_id);
  if (!inv) return fail(res, 404, 'Not found');
  if (inv.status === 'paid') return fail(res, 400, 'Invoice already paid');
  if (it.kind === 'rent') return fail(res, 400, 'Rent line cannot be removed');
  await run('DELETE FROM invoice_items WHERE id=?', it.id);
  if (it.kind === 'late_fee') await run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'late_fee','Late fee waived',0)`, inv.id); // keeps scheduler from re-adding
  await billing.recalc(inv.id);
  res.json({ ok: true });
});

// electricity: enter meter readings per room; bill split equally among the room's current guests
r.get('/properties/:id/electricity', async (req, res) => {
  const p = await ownedProperty(req.ownerId, req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  const month = req.query.month || thisMonth();
  res.json({ rate: p.electricity_rate, month, rooms: await q(`SELECT r.id, r.room_no,
      (SELECT COUNT(*) FROM tenancies WHERE room_id=r.id AND status='active') occupants,
      (SELECT curr_reading FROM meter_readings WHERE room_id=r.id AND month<? ORDER BY month DESC LIMIT 1) last_reading,
      mr.prev_reading, mr.curr_reading, mr.amount
    FROM rooms r LEFT JOIN meter_readings mr ON mr.room_id=r.id AND mr.month=? WHERE r.property_id=? ORDER BY r.room_no`, month, month, p.id) });
});
r.post('/properties/:id/electricity', async (req, res) => {
  const p = await ownedProperty(req.ownerId, req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  const { month = thisMonth(), readings = [] } = req.body || {};
  const rate = +req.body.rate > 0 ? +req.body.rate : p.electricity_rate;
  if (!(rate > 0)) return fail(res, 400, 'Set an electricity rate (₹ per unit) first');
  const results = [];
  for (const rd of readings) {
    const room = await ownedRoom(req.ownerId, rd.room_id);
    if (!room || rd.curr_reading === '' || rd.curr_reading == null) continue;
    const prev = +rd.prev_reading || 0, curr = +rd.curr_reading;
    if (curr < prev) return fail(res, 400, `Room ${room.room_no}: current reading is lower than previous`);
    if (await one('SELECT 1 FROM meter_readings WHERE room_id=? AND month=?', room.id, month)) { results.push({ room: room.room_no, skipped: 'already billed' }); continue; }
    const units = curr - prev, amount = Math.round(units * rate);
    const occupants = await q(`SELECT id FROM tenancies WHERE room_id=? AND status='active'`, room.id);
    await run('INSERT INTO meter_readings (room_id,month,prev_reading,curr_reading,rate,amount) VALUES (?,?,?,?,?,?)', room.id, month, prev, curr, rate, amount);
    if (occupants.length && amount > 0) {
      const share = Math.round(amount / occupants.length);
      for (const t of occupants) await billing.addCharge(t.id, month, 'electricity',
        `Electricity – ${monthLabel(month)} (Room ${room.room_no}: ${units} units × ₹${rate}${occupants.length > 1 ? ` ÷ ${occupants.length}` : ''})`, share);
    }
    results.push({ room: room.room_no, units, amount, perGuest: occupants.length ? Math.round(amount / occupants.length) : 0 });
  }
  if (+req.body.rate > 0 && +req.body.rate !== p.electricity_rate) await run('UPDATE properties SET electricity_rate=? WHERE id=?', rate, p.id);
  res.json({ results });
});

// ===================== complaints & notices =====================
r.get('/complaints', async (req, res) => {
  res.json(await q(`SELECT c.*, u.name guest_name, u.phone, p.name property_name,
      (SELECT r.room_no FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE t.guest_id=c.guest_id ORDER BY t.id DESC LIMIT 1) room_no
    FROM complaints c JOIN users u ON u.id=c.guest_id JOIN properties p ON p.id=c.property_id
    WHERE p.owner_id=? ORDER BY CASE c.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, c.created_at DESC`, req.ownerId));
});
r.put('/complaints/:id', async (req, res) => {
  const c = await one('SELECT c.* FROM complaints c JOIN properties p ON p.id=c.property_id WHERE c.id=? AND p.owner_id=?', req.params.id, req.ownerId);
  if (!c) return fail(res, 404, 'Not found');
  const { status, owner_note } = req.body || {};
  if (status && !['open', 'in_progress', 'resolved'].includes(status)) return fail(res, 400, 'Bad status');
  await run(`UPDATE complaints SET status=COALESCE(?,status), owner_note=COALESCE(?,owner_note), updated_at=${NOW}, resolved_at=CASE WHEN ?='resolved' AND status!='resolved' THEN ${NOW} ELSE resolved_at END WHERE id=?`, status || null, owner_note ?? null, status || '', c.id);
  if (status !== c.status || (owner_note && owner_note !== c.owner_note))
    await notify(c.guest_id, { title: `Complaint update: ${c.category}`, body: `Status: ${(status || c.status).replace('_', ' ')}${owner_note ? ' — ' + owner_note : ''}`, link: '#/complaints' });
  res.json({ ok: true });
});
r.get('/notices', async (req, res) => {
  res.json(await q('SELECT n.*, p.name property_name FROM notices n JOIN properties p ON p.id=n.property_id WHERE p.owner_id=? ORDER BY n.created_at DESC', req.ownerId));
});
r.post('/notices', async (req, res) => {
  const { property_id, title, body } = req.body || {};
  if (!await ownedProperty(req.ownerId, property_id)) return fail(res, 404, 'Property not found');
  if (!title || !body) return fail(res, 400, 'Title and message are required');
  const id = await insert('INSERT INTO notices (property_id,title,body) VALUES (?,?,?)', property_id, title, body);
  for (const g of await guestsOfProperty(property_id)) await notify(g, { title: 'Notice: ' + title, body, link: '#/notices', key: `notice:${id}:${g}` });
  res.json({ id });
});
r.delete('/notices/:id', async (req, res) => {
  const n = await one('SELECT n.id FROM notices n JOIN properties p ON p.id=n.property_id WHERE n.id=? AND p.owner_id=?', req.params.id, req.ownerId);
  if (!n) return fail(res, 404, 'Not found');
  await run('DELETE FROM notices WHERE id=?', n.id);
  res.json({ ok: true });
});

// ===================== KYC documents =====================
r.get('/documents', async (req, res) => {
  res.json(await q(`SELECT d.id, d.guest_id, d.doc_type, d.original_name, d.mime, d.size, d.status, d.note, d.uploaded_at, u.name guest_name, r.room_no, p.name property_name
    FROM documents d JOIN users u ON u.id=d.guest_id
    JOIN tenancies t ON t.id=(SELECT MAX(id) FROM tenancies WHERE guest_id=d.guest_id)
    JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE p.owner_id=? ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END, d.uploaded_at DESC`, req.ownerId));
});
r.put('/documents/:id', async (req, res) => {
  const d = await one('SELECT * FROM documents WHERE id=?', req.params.id);
  if (!d || !await ownedGuest(req.ownerId, d.guest_id)) return fail(res, 404, 'Not found');
  const { status, note } = req.body || {};
  if (!['verified', 'rejected', 'pending'].includes(status)) return fail(res, 400, 'Bad status');
  await run('UPDATE documents SET status=?, note=? WHERE id=?', status, note || '', d.id);
  await notify(d.guest_id, { title: `${d.doc_type} ${status === 'verified' ? 'verified' : status}`, body: note || '', link: '#/documents' });
  res.json({ ok: true });
});

// ===================== food =====================
r.get('/properties/:id/menu', async (req, res) => {
  if (!await ownedProperty(req.ownerId, req.params.id)) return fail(res, 404, 'Not found');
  res.json(await q('SELECT day, meal, items FROM menu WHERE property_id=?', req.params.id));
});
r.put('/properties/:id/menu', async (req, res) => {
  if (!await ownedProperty(req.ownerId, req.params.id)) return fail(res, 404, 'Not found');
  await tx(async (x) => {
    for (const m of req.body?.items || []) {
      if (!MEALS.includes(m.meal) || !(m.day >= 0 && m.day <= 6)) continue;
      if (m.items?.trim()) await x.run('INSERT INTO menu (property_id,day,meal,items) VALUES (?,?,?,?) ON CONFLICT(property_id,day,meal) DO UPDATE SET items=excluded.items', req.params.id, +m.day, m.meal, m.items.trim());
      else await x.run('DELETE FROM menu WHERE property_id=? AND day=? AND meal=?', req.params.id, +m.day, m.meal);
    }
  });
  res.json({ ok: true });
});
r.get('/properties/:id/meals', async (req, res) => {
  if (!await ownedProperty(req.ownerId, req.params.id)) return fail(res, 404, 'Not found');
  const date = req.query.date || addDays(today(), 1);
  const guests = await q(`SELECT u.id, u.name, r.room_no FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id WHERE r.property_id=? AND t.status='active' ORDER BY r.room_no`, req.params.id);
  const skips = await q(`SELECT guest_id, meal FROM meal_skips WHERE date=?`, date);
  res.json({ date, total: guests.length, meals: MEALS.map(meal => {
    const skipping = guests.filter(g => skips.some(s => s.guest_id === g.id && s.meal === meal));
    return { meal, eating: guests.length - skipping.length, skipping: skipping.map(g => `${g.name} (${g.room_no})`) };
  }) });
});

// ===================== visitors =====================
r.get('/visitors', async (req, res) => {
  const { status } = req.query;
  let sql = `SELECT v.*, u.name guest_name, p.name property_name,
      (SELECT r.room_no FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE t.guest_id=v.guest_id AND t.status='active') room_no
    FROM visitors v JOIN properties p ON p.id=v.property_id LEFT JOIN users u ON u.id=v.guest_id WHERE p.owner_id=?`;
  const params = [req.ownerId];
  if (status) { sql += ' AND v.status=?'; params.push(status); }
  res.json(await q(sql + ` ORDER BY CASE v.status WHEN 'in' THEN 0 WHEN 'expected' THEN 1 ELSE 2 END, COALESCE(v.in_time, v.expected_on, v.created_at) DESC LIMIT 200`, ...params));
});
r.post('/visitors', async (req, res) => {
  const { property_id, guest_id, visitor_name, phone, purpose } = req.body || {};
  if (!await ownedProperty(req.ownerId, property_id)) return fail(res, 404, 'Property not found');
  if (!visitor_name) return fail(res, 400, 'Visitor name is required');
  if (guest_id && !await ownedGuest(req.ownerId, guest_id)) return fail(res, 404, 'Guest not found');
  const id = await insert(`INSERT INTO visitors (property_id,guest_id,visitor_name,phone,purpose,expected_on,in_time,status) VALUES (?,?,?,?,?,?,${NOW},'in')`,
    property_id, guest_id || null, visitor_name, phone || '', purpose || '', today());
  if (guest_id) await notify(+guest_id, { title: `Visitor at the gate: ${visitor_name}`, body: purpose || '', link: '#/visitors', external: false });
  res.json({ id });
});
r.post('/visitors/:id/:action', async (req, res) => {
  const v = await one('SELECT v.* FROM visitors v JOIN properties p ON p.id=v.property_id WHERE v.id=? AND p.owner_id=?', req.params.id, req.ownerId);
  if (!v) return fail(res, 404, 'Not found');
  if (req.params.action === 'checkin' && v.status === 'expected') {
    await run(`UPDATE visitors SET status='in', in_time=${NOW} WHERE id=?`, v.id);
    if (v.guest_id) await notify(v.guest_id, { title: `${v.visitor_name} has arrived`, link: '#/visitors', external: false });
  } else if (req.params.action === 'checkout' && v.status === 'in') await run(`UPDATE visitors SET status='out', out_time=${NOW} WHERE id=?`, v.id);
  else return fail(res, 400, 'Not allowed in current state');
  res.json({ ok: true });
});

// ===================== staff =====================
r.get('/staff', async (req, res) => {
  const m = req.query.month || thisMonth();
  res.json(await q(`SELECT s.*, p.name property_name,
      (SELECT COALESCE(SUM(amount),0) FROM expenses WHERE staff_id=s.id AND category='Salary' AND note LIKE '%' || ?::text || '%') paid_this_month
    FROM staff s LEFT JOIN properties p ON p.id=s.property_id WHERE s.owner_id=? ORDER BY s.active DESC, s.name`, monthLabel(m), req.ownerId));
});
r.post('/staff', async (req, res) => {
  const { name, role, phone, salary, joined_on, property_id } = req.body || {};
  if (!name || !role) return fail(res, 400, 'Name and role are required');
  if (property_id && !await ownedProperty(req.ownerId, property_id)) return fail(res, 404, 'Property not found');
  res.json({ id: await insert('INSERT INTO staff (owner_id,property_id,name,role,phone,salary,joined_on) VALUES (?,?,?,?,?,?,?)',
    req.ownerId, property_id || null, name, role, phone || '', int(salary), joined_on || today()) });
});
r.put('/staff/:id', async (req, res) => {
  const s = await one('SELECT * FROM staff WHERE id=? AND owner_id=?', req.params.id, req.ownerId);
  if (!s) return fail(res, 404, 'Not found');
  const b = { ...s, ...req.body };
  if (b.property_id && !await ownedProperty(req.ownerId, b.property_id)) return fail(res, 404, 'Property not found');
  await run('UPDATE staff SET name=?, role=?, phone=?, salary=?, property_id=?, active=? WHERE id=?', b.name, b.role, b.phone || '', int(b.salary), b.property_id || null, b.active == 0 || b.active === false ? 0 : 1, s.id);
  res.json({ ok: true });
});
r.post('/staff/:id/pay', async (req, res) => {
  const s = await one('SELECT * FROM staff WHERE id=? AND owner_id=?', req.params.id, req.ownerId);
  if (!s) return fail(res, 404, 'Not found');
  const month = req.body?.month || thisMonth();
  const amount = int(req.body?.amount, s.salary);
  if (!amount) return fail(res, 400, 'Amount is required');
  await run(`INSERT INTO expenses (owner_id,property_id,staff_id,category,amount,date,note) VALUES (?,?,?,'Salary',?,?,?)`,
    req.ownerId, s.property_id, s.id, amount, req.body?.date || today(), `Salary – ${s.name} – ${monthLabel(month)}`);
  res.json({ ok: true });
});

// ===================== expenses =====================
r.get('/expenses', async (req, res) => {
  const { month, property_id } = req.query;
  let sql = `SELECT e.*, p.name property_name FROM expenses e LEFT JOIN properties p ON p.id=e.property_id WHERE e.owner_id=?`;
  const params = [req.ownerId];
  if (month) { sql += ' AND substr(e.date,1,7)=?'; params.push(month); }
  if (property_id) { sql += ' AND e.property_id=?'; params.push(property_id); }
  res.json(await q(sql + ' ORDER BY e.date DESC, e.id DESC', ...params));
});
r.post('/expenses', async (req, res) => {
  const { category, amount, date, note, property_id } = req.body || {};
  if (!category || !int(amount)) return fail(res, 400, 'Category and amount are required');
  if (property_id && !await ownedProperty(req.ownerId, property_id)) return fail(res, 404, 'Property not found');
  res.json({ id: await insert('INSERT INTO expenses (owner_id,property_id,category,amount,date,note) VALUES (?,?,?,?,?,?)',
    req.ownerId, property_id || null, category, int(amount), date || today(), note || '') });
});
r.delete('/expenses/:id', async (req, res) => {
  if (!(await run('DELETE FROM expenses WHERE id=? AND owner_id=?', req.params.id, req.ownerId)).changes) return fail(res, 404, 'Not found');
  res.json({ ok: true });
});

// ===================== reports =====================
r.get('/reports', async (req, res) => {
  const months = Math.min(24, Math.max(1, int(req.query.months, 6)));
  const pid = req.query.property_id ? +req.query.property_id : null;
  if (pid && !await ownedProperty(req.ownerId, pid)) return fail(res, 404, 'Not found');
  const now = new Date();
  const list = Array.from({ length: months }, (_, i) => ymd(new Date(now.getFullYear(), now.getMonth() - (months - 1 - i), 1)).slice(0, 7));
  const pf = pid ? ' AND p.id=' + pid : '';
  const series = await Promise.all(list.map(async m => {
    // income = money actually received that month (cash basis); deposit adjustments excluded
    const income = (await one(`SELECT COALESCE(SUM(i.amount),0) s FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.status='paid'
      AND COALESCE(i.method,'')!='Deposit adjustment' AND substr(i.paid_at,1,7)=?${pf}`, req.ownerId, m)).s;
    const billed = (await one(`SELECT COALESCE(SUM(i.amount),0) s FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.month=?${pf}`, req.ownerId, m)).s;
    const expenses = (await one(`SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE owner_id=? AND substr(date,1,7)=?${pid ? ' AND property_id=' + pid : ''}`, req.ownerId, m)).s;
    return { month: m, income, billed, expenses, profit: income - expenses };
  }));
  const from = list[0] + '-01';
  const byCategory = await q(`SELECT category, SUM(amount) amount FROM expenses WHERE owner_id=? AND date>=?${pid ? ' AND property_id=' + pid : ''} GROUP BY category ORDER BY amount DESC`, req.ownerId, from);
  const incomeByKind = await q(`SELECT it.kind, SUM(it.amount) amount FROM invoice_items it JOIN invoices i ON i.id=it.invoice_id ${P_JOIN}
    WHERE p.owner_id=? AND i.status='paid' AND substr(i.paid_at,1,10)>=?${pf} GROUP BY it.kind ORDER BY amount DESC`, req.ownerId, from);
  const t = today();
  const aging = await one(`SELECT
      COALESCE(SUM(CASE WHEN i.due_date>=? THEN i.amount END),0) not_due,
      COALESCE(SUM(CASE WHEN i.due_date<? AND (?::date - i.due_date::date)<=30 THEN i.amount END),0) d0_30,
      COALESCE(SUM(CASE WHEN (?::date - i.due_date::date)>30 THEN i.amount END),0) d30plus
    FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.status!='paid'${pf}`, t, t, t, t, req.ownerId);
  const defaulters = await q(`SELECT u.name, u.phone, rm.room_no, SUM(i.amount) amount, MIN(i.due_date) oldest FROM invoices i ${P_JOIN} JOIN users u ON u.id=t.guest_id
    WHERE p.owner_id=? AND i.status!='paid' AND i.due_date<?${pf} GROUP BY t.id, u.name, u.phone, rm.room_no ORDER BY amount DESC LIMIT 10`, req.ownerId, t);
  res.json({ series, byCategory, incomeByKind, aging, defaulters });
});

module.exports = r;
