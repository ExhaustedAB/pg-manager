const express = require('express');
const crypto = require('crypto');
const { hashPassword } = require('../db');
const { q, one, run, today, thisMonth, addDays, monthLabel, inr, ymd, tx } = require('../lib/util');
const { fail, auth, ownedProperty, ownedRoom, ownedTenancy, ownedInvoice, ownedGuest, activeTenancy } = require('../lib/access');
const billing = require('../lib/billing');
const { notify } = require('../lib/notify');

const r = express.Router();
r.use(auth('owner'));

const P_JOIN = 'JOIN tenancies t ON t.id=i.tenancy_id JOIN rooms rm ON rm.id=t.room_id JOIN properties p ON p.id=rm.property_id';
const MEALS = ['breakfast', 'lunch', 'dinner'];
const int = (v, d = 0) => Number.isFinite(+v) && v !== '' && v != null ? Math.round(+v) : d;
const guestsOfProperty = (pid) => q(`SELECT t.guest_id FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE r.property_id=? AND t.status='active'`, pid).map(x => x.guest_id);

// ===================== dashboard =====================
r.get('/dashboard', (req, res) => {
  const oid = req.user.id, m = thisMonth();
  const beds = one(`SELECT COALESCE(SUM(capacity),0) total FROM rooms r JOIN properties p ON p.id=r.property_id WHERE p.owner_id=?`, oid).total;
  const occupied = one(`SELECT COUNT(*) c FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE p.owner_id=? AND t.status='active'`, oid).c;
  const money = one(`SELECT COALESCE(SUM(CASE WHEN i.status='paid' THEN i.amount END),0) collected,
      COALESCE(SUM(CASE WHEN i.status!='paid' THEN i.amount END),0) pending FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.month=?`, oid, m);
  const overdue = one(`SELECT COALESCE(SUM(i.amount),0) amt, COUNT(*) c FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.status!='paid' AND i.due_date < ?`, oid, today());
  const expenses = one(`SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE owner_id=? AND substr(date,1,7)=?`, oid, m).s;
  const openComplaints = one(`SELECT COUNT(*) c FROM complaints c JOIN properties p ON p.id=c.property_id WHERE p.owner_id=? AND c.status!='resolved'`, oid).c;
  const pendingDocs = one(`SELECT COUNT(*) c FROM documents d WHERE d.status='pending' AND d.guest_id IN (
      SELECT t.guest_id FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE p.owner_id=?)`, oid).c;
  const leaving = q(`SELECT u.name, t.planned_exit_date, r.room_no FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
      WHERE p.owner_id=? AND t.status='active' AND t.planned_exit_date IS NOT NULL ORDER BY t.planned_exit_date`, oid);
  const visitorsIn = one(`SELECT COUNT(*) c FROM visitors v JOIN properties p ON p.id=v.property_id WHERE p.owner_id=? AND v.status='in'`, oid).c;
  const visitorsExpected = one(`SELECT COUNT(*) c FROM visitors v JOIN properties p ON p.id=v.property_id WHERE p.owner_id=? AND v.status='expected' AND v.expected_on<=?`, oid, today()).c;
  const tomorrow = addDays(today(), 1);
  const meals = Object.fromEntries(MEALS.map(meal => [meal, one(`SELECT COUNT(*) c FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
      WHERE p.owner_id=? AND t.status='active' AND NOT EXISTS (SELECT 1 FROM meal_skips s WHERE s.guest_id=t.guest_id AND s.date=? AND s.meal=?)`, oid, tomorrow, meal).c]));
  const properties = one('SELECT COUNT(*) c FROM properties WHERE owner_id=?', oid).c;
  res.json({ month: m, beds, occupied, vacant: beds - occupied, ...money, overdue, expenses, openComplaints, pendingDocs, leaving,
    visitorsIn, visitorsExpected, meals, tomorrow, properties });
});

// ===================== properties & rooms =====================
const PROP_FIELDS = ['name', 'address', 'city', 'upi_id', 'due_day', 'auto_invoice', 'late_fee_type', 'late_fee_amount', 'late_fee_cap', 'grace_days', 'electricity_rate', 'notice_period_days', 'house_rules'];
function propValues(b) {
  return {
    name: b.name, address: b.address || '', city: b.city || '', upi_id: b.upi_id || '',
    due_day: Math.min(28, Math.max(1, int(b.due_day, 5))), auto_invoice: b.auto_invoice === false || b.auto_invoice === '0' || b.auto_invoice === 0 ? 0 : 1,
    late_fee_type: ['none', 'flat', 'per_day'].includes(b.late_fee_type) ? b.late_fee_type : 'none',
    late_fee_amount: Math.max(0, int(b.late_fee_amount)), late_fee_cap: Math.max(0, int(b.late_fee_cap)), grace_days: Math.max(0, int(b.grace_days)),
    electricity_rate: Math.max(0, +b.electricity_rate || 0), notice_period_days: Math.max(0, int(b.notice_period_days, 30)), house_rules: b.house_rules || '',
  };
}
r.get('/properties', (req, res) => {
  res.json(q(`SELECT p.*, (SELECT COUNT(*) FROM rooms WHERE property_id=p.id) rooms,
      (SELECT COALESCE(SUM(capacity),0) FROM rooms WHERE property_id=p.id) beds,
      (SELECT COUNT(*) FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE r.property_id=p.id AND t.status='active') occupied
    FROM properties p WHERE owner_id=? ORDER BY p.id`, req.user.id));
});
r.post('/properties', (req, res) => {
  if (!req.body?.name) return fail(res, 400, 'Property name is required');
  const v = propValues(req.body);
  const id = run(`INSERT INTO properties (owner_id,${PROP_FIELDS.join(',')}) VALUES (?,${PROP_FIELDS.map(() => '?').join(',')})`, req.user.id, ...PROP_FIELDS.map(f => v[f])).lastInsertRowid;
  res.json({ id });
});
r.put('/properties/:id', (req, res) => {
  const p = ownedProperty(req.user.id, req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  const v = propValues({ ...p, ...req.body });
  run(`UPDATE properties SET ${PROP_FIELDS.map(f => f + '=?').join(',')} WHERE id=?`, ...PROP_FIELDS.map(f => v[f]), p.id);
  res.json({ ok: true });
});

r.get('/properties/:id/rooms', (req, res) => {
  if (!ownedProperty(req.user.id, req.params.id)) return fail(res, 404, 'Not found');
  const rooms = q('SELECT * FROM rooms WHERE property_id=? ORDER BY room_no', req.params.id);
  const occ = q(`SELECT t.id tenancy_id, t.room_id, u.name, u.phone FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id WHERE r.property_id=? AND t.status='active'`, req.params.id);
  res.json(rooms.map(rm => ({ ...rm, occupants: occ.filter(o => o.room_id === rm.id) })));
});
r.post('/properties/:id/rooms', (req, res) => {
  if (!ownedProperty(req.user.id, req.params.id)) return fail(res, 404, 'Not found');
  const { room_no, capacity, rent, room_type } = req.body || {};
  if (!room_no || !rent) return fail(res, 400, 'Room number and rent are required');
  try {
    res.json({ id: run('INSERT INTO rooms (property_id,room_no,capacity,rent,room_type) VALUES (?,?,?,?,?)', req.params.id, String(room_no), int(capacity, 1) || 1, int(rent), room_type || 'Non-AC').lastInsertRowid });
  } catch { fail(res, 400, 'Room number already exists in this property'); }
});
r.put('/rooms/:id', (req, res) => {
  const room = ownedRoom(req.user.id, req.params.id);
  if (!room) return fail(res, 404, 'Not found');
  const { capacity, rent, room_type } = req.body || {};
  const occ = one(`SELECT COUNT(*) c FROM tenancies WHERE room_id=? AND status='active'`, room.id).c;
  if (int(capacity, room.capacity) < occ) return fail(res, 400, `Room has ${occ} guests; capacity cannot be lower`);
  run('UPDATE rooms SET capacity=?,rent=?,room_type=? WHERE id=?', int(capacity, room.capacity), int(rent, room.rent), room_type || room.room_type, room.id);
  res.json({ ok: true });
});
r.delete('/rooms/:id', (req, res) => {
  const room = ownedRoom(req.user.id, req.params.id);
  if (!room) return fail(res, 404, 'Not found');
  if (one('SELECT 1 FROM tenancies WHERE room_id=?', room.id)) return fail(res, 400, 'Room has tenancy history and cannot be deleted');
  run('DELETE FROM rooms WHERE id=?', room.id);
  res.json({ ok: true });
});

// ===================== guests & stays =====================
r.get('/guests', (req, res) => {
  res.json(q(`SELECT t.id tenancy_id, t.start_date, t.end_date, t.rent, t.deposit, t.status, t.planned_exit_date, t.notice_given_on,
      t.agreement_accepted_at, t.deposit_refund, t.deposit_deductions, t.deduction_note, t.dues_adjusted,
      u.id guest_id, u.name, u.email, u.phone, r.room_no, p.name property_name, p.id property_id,
      (SELECT COALESCE(SUM(amount),0) FROM invoices WHERE tenancy_id=t.id AND status!='paid') dues,
      (SELECT COUNT(*) FROM documents WHERE guest_id=u.id AND status='verified') docs_verified,
      (SELECT COUNT(*) FROM documents WHERE guest_id=u.id AND status='pending') docs_pending
    FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE p.owner_id=? ORDER BY t.status, u.name`, req.user.id));
});
r.post('/guests', (req, res) => {
  const { name, email, phone, room_id, start_date, rent, deposit, password } = req.body || {};
  if (!name || !email || !room_id || !start_date) return fail(res, 400, 'Name, email, room and start date are required');
  const room = ownedRoom(req.user.id, room_id);
  if (!room) return fail(res, 404, 'Room not found');
  if (one(`SELECT COUNT(*) c FROM tenancies WHERE room_id=? AND status='active'`, room.id).c >= room.capacity) return fail(res, 400, 'Room is full');
  let guest = one('SELECT * FROM users WHERE email=?', email.toLowerCase());
  let tempPassword = null;
  if (guest) {
    if (guest.role !== 'guest') return fail(res, 400, 'This email belongs to an owner account');
    if (activeTenancy(guest.id)) return fail(res, 400, 'This guest already has an active stay');
  } else {
    tempPassword = password || crypto.randomBytes(4).toString('hex');
    guest = { id: run(`INSERT INTO users (name,email,phone,password_hash,role,owner_id) VALUES (?,?,?,?,'guest',?)`,
      name, email.toLowerCase(), phone || '', hashPassword(tempPassword), req.user.id).lastInsertRowid };
  }
  const tid = run('INSERT INTO tenancies (guest_id,room_id,start_date,rent,deposit) VALUES (?,?,?,?,?)',
    guest.id, room.id, start_date, int(rent, room.rent) || room.rent, int(deposit)).lastInsertRowid;
  notify(guest.id, { title: 'Welcome to your new PG! 🏠', body: 'Please upload your ID documents and accept your rental agreement from the Documents page.', link: '#/documents', external: false });
  if (start_date.slice(0, 7) <= thisMonth()) billing.ensureRentInvoice(tid, start_date.slice(0, 7));
  res.json({ tenancy_id: tid, tempPassword });
});
r.post('/tenancies/:id/move', (req, res) => {
  const t = ownedTenancy(req.user.id, req.params.id);
  const room = ownedRoom(req.user.id, req.body?.room_id);
  if (!t || t.status !== 'active' || !room) return fail(res, 404, 'Not found');
  if (one(`SELECT COUNT(*) c FROM tenancies WHERE room_id=? AND status='active'`, room.id).c >= room.capacity) return fail(res, 400, 'Target room is full');
  const newRent = int(req.body?.rent, t.rent);
  run('UPDATE tenancies SET room_id=?, rent=? WHERE id=?', room.id, newRent, t.id);
  notify(t.guest_id, { title: `Room changed to ${room.room_no}`, body: `Your rent from next bill is ${inr(newRent)}.`, link: '#/' });
  res.json({ ok: true });
});
r.put('/tenancies/:id', (req, res) => {
  const t = ownedTenancy(req.user.id, req.params.id);
  if (!t) return fail(res, 404, 'Not found');
  run('UPDATE tenancies SET rent=?, deposit=? WHERE id=?', int(req.body?.rent, t.rent), int(req.body?.deposit, t.deposit), t.id);
  res.json({ ok: true });
});

// move-out settlement: preview, then confirm
r.get('/tenancies/:id/settlement', (req, res) => {
  const t = ownedTenancy(req.user.id, req.params.id);
  if (!t || t.status !== 'active') return fail(res, 404, 'Active stay not found');
  const unpaid = q(`SELECT id, month, amount, status FROM invoices WHERE tenancy_id=? AND status!='paid' ORDER BY month`, t.id);
  res.json({ deposit: t.deposit, unpaid, dues: unpaid.reduce((s, i) => s + i.amount, 0), planned_exit_date: t.planned_exit_date });
});
r.post('/tenancies/:id/vacate', (req, res) => {
  const t = ownedTenancy(req.user.id, req.params.id);
  if (!t || t.status !== 'active') return fail(res, 404, 'Active stay not found');
  const b = req.body || {};
  const deductions = Math.max(0, int(b.deductions));
  const unpaid = q(`SELECT * FROM invoices WHERE tenancy_id=? AND status!='paid'`, t.id);
  const adjust = b.adjust_dues !== false && b.adjust_dues !== 'false';
  const duesAdjusted = adjust ? unpaid.reduce((s, i) => s + i.amount, 0) : 0;
  const refund = t.deposit - deductions - duesAdjusted;
  tx(() => {
    if (adjust) for (const i of unpaid) run(`UPDATE invoices SET status='paid', method='Deposit adjustment', paid_at=datetime('now') WHERE id=?`, i.id);
    run(`UPDATE tenancies SET status='ended', end_date=?, deposit_deductions=?, deduction_note=?, dues_adjusted=?, deposit_refund=?, refund_method=?, refund_ref=? WHERE id=?`,
      b.end_date || today(), deductions, b.deduction_note || '', duesAdjusted, refund, b.refund_method || '', b.refund_ref || '', t.id);
  });
  const msg = refund >= 0 ? `Deposit refund: ${inr(refund)}` : `Amount still payable after deposit: ${inr(-refund)}`;
  notify(t.guest_id, { title: 'Move-out settled', body: `Deposit ${inr(t.deposit)} − deductions ${inr(deductions)} − dues ${inr(duesAdjusted)}. ${msg}.`, link: '#/' });
  res.json({ ok: true, refund });
});

// ===================== invoices & charges =====================
r.get('/invoices', (req, res) => {
  const { month, status, property_id } = req.query;
  let sql = `SELECT i.*, u.name guest_name, u.phone, rm.room_no, p.name property_name, t.id tenancy_id
    FROM invoices i ${P_JOIN} JOIN users u ON u.id=t.guest_id WHERE p.owner_id=?`;
  const params = [req.user.id];
  if (month) { sql += ' AND i.month=?'; params.push(month); }
  if (status === 'overdue') { sql += ` AND i.status!='paid' AND i.due_date<?`; params.push(today()); }
  else if (status) { sql += ' AND i.status=?'; params.push(status); }
  if (property_id) { sql += ' AND p.id=?'; params.push(property_id); }
  const list = q(sql + ' ORDER BY i.month DESC, u.name, i.is_rent DESC', ...params);
  const items = list.length ? q(`SELECT * FROM invoice_items WHERE invoice_id IN (${list.map(() => '?').join(',')}) ORDER BY id`, ...list.map(i => i.id)) : [];
  res.json(list.map(i => ({ ...i, items: items.filter(it => it.invoice_id === i.id) })));
});
r.post('/invoices/generate', (req, res) => {
  const month = req.body?.month || thisMonth();
  res.json({ created: billing.generateMonth(month, { ownerId: req.user.id }), month });
});
r.post('/invoices/:id/mark-paid', (req, res) => {
  const inv = ownedInvoice(req.user.id, req.params.id);
  if (!inv) return fail(res, 404, 'Not found');
  billing.markPaid(inv.id, { method: req.body?.method, ref: req.body?.payment_ref });
  res.json({ ok: true });
});
r.post('/invoices/:id/reject', (req, res) => {
  const inv = ownedInvoice(req.user.id, req.params.id);
  if (!inv) return fail(res, 404, 'Not found');
  run(`UPDATE invoices SET status='due', method=NULL, payment_ref=NULL WHERE id=?`, inv.id);
  notify(inv.guest_id, { title: 'Payment not confirmed', body: `Your owner could not verify the payment of ${inr(inv.amount)} (${monthLabel(inv.month)}). Please check and try again.`, link: '#/rent' });
  res.json({ ok: true });
});
r.post('/tenancies/:id/charges', (req, res) => {
  const t = ownedTenancy(req.user.id, req.params.id);
  if (!t) return fail(res, 404, 'Not found');
  const { month, description, amount } = req.body || {};
  if (!description || !int(amount)) return fail(res, 400, 'Description and amount are required');
  res.json({ invoice_id: billing.addCharge(t.id, month || thisMonth(), 'other', description, int(amount)) });
});
r.delete('/invoice-items/:id', (req, res) => {
  const it = one('SELECT * FROM invoice_items WHERE id=?', req.params.id);
  const inv = it && ownedInvoice(req.user.id, it.invoice_id);
  if (!inv) return fail(res, 404, 'Not found');
  if (inv.status === 'paid') return fail(res, 400, 'Invoice already paid');
  if (it.kind === 'rent') return fail(res, 400, 'Rent line cannot be removed');
  run('DELETE FROM invoice_items WHERE id=?', it.id);
  if (it.kind === 'late_fee') run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'late_fee','Late fee waived',0)`, inv.id); // keeps scheduler from re-adding
  billing.recalc(inv.id);
  res.json({ ok: true });
});

// electricity: enter meter readings per room; bill split equally among the room's current guests
r.get('/properties/:id/electricity', (req, res) => {
  const p = ownedProperty(req.user.id, req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  const month = req.query.month || thisMonth();
  res.json({ rate: p.electricity_rate, month, rooms: q(`SELECT r.id, r.room_no,
      (SELECT COUNT(*) FROM tenancies WHERE room_id=r.id AND status='active') occupants,
      (SELECT curr_reading FROM meter_readings WHERE room_id=r.id AND month<? ORDER BY month DESC LIMIT 1) last_reading,
      mr.prev_reading, mr.curr_reading, mr.amount
    FROM rooms r LEFT JOIN meter_readings mr ON mr.room_id=r.id AND mr.month=? WHERE r.property_id=? ORDER BY r.room_no`, month, month, p.id) });
});
r.post('/properties/:id/electricity', (req, res) => {
  const p = ownedProperty(req.user.id, req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  const { month = thisMonth(), readings = [] } = req.body || {};
  const rate = +req.body.rate > 0 ? +req.body.rate : p.electricity_rate;
  if (!(rate > 0)) return fail(res, 400, 'Set an electricity rate (₹ per unit) first');
  const results = [];
  for (const rd of readings) {
    const room = ownedRoom(req.user.id, rd.room_id);
    if (!room || rd.curr_reading === '' || rd.curr_reading == null) continue;
    const prev = +rd.prev_reading || 0, curr = +rd.curr_reading;
    if (curr < prev) return fail(res, 400, `Room ${room.room_no}: current reading is lower than previous`);
    if (one('SELECT 1 FROM meter_readings WHERE room_id=? AND month=?', room.id, month)) { results.push({ room: room.room_no, skipped: 'already billed' }); continue; }
    const units = curr - prev, amount = Math.round(units * rate);
    const occupants = q(`SELECT id FROM tenancies WHERE room_id=? AND status='active'`, room.id);
    run('INSERT INTO meter_readings (room_id,month,prev_reading,curr_reading,rate,amount) VALUES (?,?,?,?,?,?)', room.id, month, prev, curr, rate, amount);
    if (occupants.length && amount > 0) {
      const share = Math.round(amount / occupants.length);
      for (const t of occupants) billing.addCharge(t.id, month, 'electricity',
        `Electricity – ${monthLabel(month)} (Room ${room.room_no}: ${units} units × ₹${rate}${occupants.length > 1 ? ` ÷ ${occupants.length}` : ''})`, share);
    }
    results.push({ room: room.room_no, units, amount, perGuest: occupants.length ? Math.round(amount / occupants.length) : 0 });
  }
  if (+req.body.rate > 0 && +req.body.rate !== p.electricity_rate) run('UPDATE properties SET electricity_rate=? WHERE id=?', rate, p.id);
  res.json({ results });
});

// ===================== complaints & notices =====================
r.get('/complaints', (req, res) => {
  res.json(q(`SELECT c.*, u.name guest_name, u.phone, p.name property_name,
      (SELECT r.room_no FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE t.guest_id=c.guest_id ORDER BY t.id DESC LIMIT 1) room_no
    FROM complaints c JOIN users u ON u.id=c.guest_id JOIN properties p ON p.id=c.property_id
    WHERE p.owner_id=? ORDER BY CASE c.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, c.created_at DESC`, req.user.id));
});
r.put('/complaints/:id', (req, res) => {
  const c = one('SELECT c.* FROM complaints c JOIN properties p ON p.id=c.property_id WHERE c.id=? AND p.owner_id=?', req.params.id, req.user.id);
  if (!c) return fail(res, 404, 'Not found');
  const { status, owner_note } = req.body || {};
  if (status && !['open', 'in_progress', 'resolved'].includes(status)) return fail(res, 400, 'Bad status');
  run(`UPDATE complaints SET status=COALESCE(?,status), owner_note=COALESCE(?,owner_note), updated_at=datetime('now') WHERE id=?`, status || null, owner_note ?? null, c.id);
  if (status !== c.status || (owner_note && owner_note !== c.owner_note))
    notify(c.guest_id, { title: `Complaint update: ${c.category}`, body: `Status: ${(status || c.status).replace('_', ' ')}${owner_note ? ' — ' + owner_note : ''}`, link: '#/complaints' });
  res.json({ ok: true });
});
r.get('/notices', (req, res) => {
  res.json(q('SELECT n.*, p.name property_name FROM notices n JOIN properties p ON p.id=n.property_id WHERE p.owner_id=? ORDER BY n.created_at DESC', req.user.id));
});
r.post('/notices', (req, res) => {
  const { property_id, title, body } = req.body || {};
  if (!ownedProperty(req.user.id, property_id)) return fail(res, 404, 'Property not found');
  if (!title || !body) return fail(res, 400, 'Title and message are required');
  const id = run('INSERT INTO notices (property_id,title,body) VALUES (?,?,?)', property_id, title, body).lastInsertRowid;
  for (const g of guestsOfProperty(property_id)) notify(g, { title: '📢 ' + title, body, link: '#/notices', key: `notice:${id}:${g}` });
  res.json({ id });
});
r.delete('/notices/:id', (req, res) => {
  const n = one('SELECT n.id FROM notices n JOIN properties p ON p.id=n.property_id WHERE n.id=? AND p.owner_id=?', req.params.id, req.user.id);
  if (!n) return fail(res, 404, 'Not found');
  run('DELETE FROM notices WHERE id=?', n.id);
  res.json({ ok: true });
});

// ===================== KYC documents =====================
r.get('/documents', (req, res) => {
  res.json(q(`SELECT d.id, d.guest_id, d.doc_type, d.original_name, d.mime, d.size, d.status, d.note, d.uploaded_at, u.name guest_name, r.room_no, p.name property_name
    FROM documents d JOIN users u ON u.id=d.guest_id
    JOIN tenancies t ON t.id=(SELECT MAX(id) FROM tenancies WHERE guest_id=d.guest_id)
    JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE p.owner_id=? ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END, d.uploaded_at DESC`, req.user.id));
});
r.put('/documents/:id', (req, res) => {
  const d = one('SELECT * FROM documents WHERE id=?', req.params.id);
  if (!d || !ownedGuest(req.user.id, d.guest_id)) return fail(res, 404, 'Not found');
  const { status, note } = req.body || {};
  if (!['verified', 'rejected', 'pending'].includes(status)) return fail(res, 400, 'Bad status');
  run('UPDATE documents SET status=?, note=? WHERE id=?', status, note || '', d.id);
  notify(d.guest_id, { title: `${d.doc_type} ${status === 'verified' ? 'verified ✅' : status}`, body: note || '', link: '#/documents' });
  res.json({ ok: true });
});

// ===================== food =====================
r.get('/properties/:id/menu', (req, res) => {
  if (!ownedProperty(req.user.id, req.params.id)) return fail(res, 404, 'Not found');
  res.json(q('SELECT day, meal, items FROM menu WHERE property_id=?', req.params.id));
});
r.put('/properties/:id/menu', (req, res) => {
  if (!ownedProperty(req.user.id, req.params.id)) return fail(res, 404, 'Not found');
  tx(() => {
    for (const m of req.body?.items || []) {
      if (!MEALS.includes(m.meal) || !(m.day >= 0 && m.day <= 6)) continue;
      if (m.items?.trim()) run('INSERT INTO menu (property_id,day,meal,items) VALUES (?,?,?,?) ON CONFLICT(property_id,day,meal) DO UPDATE SET items=excluded.items', req.params.id, +m.day, m.meal, m.items.trim());
      else run('DELETE FROM menu WHERE property_id=? AND day=? AND meal=?', req.params.id, +m.day, m.meal);
    }
  });
  res.json({ ok: true });
});
r.get('/properties/:id/meals', (req, res) => {
  if (!ownedProperty(req.user.id, req.params.id)) return fail(res, 404, 'Not found');
  const date = req.query.date || addDays(today(), 1);
  const guests = q(`SELECT u.id, u.name, r.room_no FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id WHERE r.property_id=? AND t.status='active' ORDER BY r.room_no`, req.params.id);
  const skips = q(`SELECT guest_id, meal FROM meal_skips WHERE date=?`, date);
  res.json({ date, total: guests.length, meals: MEALS.map(meal => {
    const skipping = guests.filter(g => skips.some(s => s.guest_id === g.id && s.meal === meal));
    return { meal, eating: guests.length - skipping.length, skipping: skipping.map(g => `${g.name} (${g.room_no})`) };
  }) });
});

// ===================== visitors =====================
r.get('/visitors', (req, res) => {
  const { status } = req.query;
  let sql = `SELECT v.*, u.name guest_name, p.name property_name,
      (SELECT r.room_no FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE t.guest_id=v.guest_id AND t.status='active') room_no
    FROM visitors v JOIN properties p ON p.id=v.property_id LEFT JOIN users u ON u.id=v.guest_id WHERE p.owner_id=?`;
  const params = [req.user.id];
  if (status) { sql += ' AND v.status=?'; params.push(status); }
  res.json(q(sql + ` ORDER BY CASE v.status WHEN 'in' THEN 0 WHEN 'expected' THEN 1 ELSE 2 END, COALESCE(v.in_time, v.expected_on, v.created_at) DESC LIMIT 200`, ...params));
});
r.post('/visitors', (req, res) => {
  const { property_id, guest_id, visitor_name, phone, purpose } = req.body || {};
  if (!ownedProperty(req.user.id, property_id)) return fail(res, 404, 'Property not found');
  if (!visitor_name) return fail(res, 400, 'Visitor name is required');
  if (guest_id && !ownedGuest(req.user.id, guest_id)) return fail(res, 404, 'Guest not found');
  const id = run(`INSERT INTO visitors (property_id,guest_id,visitor_name,phone,purpose,expected_on,in_time,status) VALUES (?,?,?,?,?,?,datetime('now','localtime'),'in')`,
    property_id, guest_id || null, visitor_name, phone || '', purpose || '', today()).lastInsertRowid;
  if (guest_id) notify(+guest_id, { title: `Visitor at the gate: ${visitor_name}`, body: purpose || '', link: '#/visitors', external: false });
  res.json({ id });
});
r.post('/visitors/:id/:action', (req, res) => {
  const v = one('SELECT v.* FROM visitors v JOIN properties p ON p.id=v.property_id WHERE v.id=? AND p.owner_id=?', req.params.id, req.user.id);
  if (!v) return fail(res, 404, 'Not found');
  if (req.params.action === 'checkin' && v.status === 'expected') {
    run(`UPDATE visitors SET status='in', in_time=datetime('now','localtime') WHERE id=?`, v.id);
    if (v.guest_id) notify(v.guest_id, { title: `${v.visitor_name} has arrived`, link: '#/visitors', external: false });
  } else if (req.params.action === 'checkout' && v.status === 'in') run(`UPDATE visitors SET status='out', out_time=datetime('now','localtime') WHERE id=?`, v.id);
  else return fail(res, 400, 'Not allowed in current state');
  res.json({ ok: true });
});

// ===================== staff =====================
r.get('/staff', (req, res) => {
  const m = req.query.month || thisMonth();
  res.json(q(`SELECT s.*, p.name property_name,
      (SELECT COALESCE(SUM(amount),0) FROM expenses WHERE staff_id=s.id AND category='Salary' AND note LIKE '%' || ? || '%') paid_this_month
    FROM staff s LEFT JOIN properties p ON p.id=s.property_id WHERE s.owner_id=? ORDER BY s.active DESC, s.name`, monthLabel(m), req.user.id));
});
r.post('/staff', (req, res) => {
  const { name, role, phone, salary, joined_on, property_id } = req.body || {};
  if (!name || !role) return fail(res, 400, 'Name and role are required');
  if (property_id && !ownedProperty(req.user.id, property_id)) return fail(res, 404, 'Property not found');
  res.json({ id: run('INSERT INTO staff (owner_id,property_id,name,role,phone,salary,joined_on) VALUES (?,?,?,?,?,?,?)',
    req.user.id, property_id || null, name, role, phone || '', int(salary), joined_on || today()).lastInsertRowid });
});
r.put('/staff/:id', (req, res) => {
  const s = one('SELECT * FROM staff WHERE id=? AND owner_id=?', req.params.id, req.user.id);
  if (!s) return fail(res, 404, 'Not found');
  const b = { ...s, ...req.body };
  if (b.property_id && !ownedProperty(req.user.id, b.property_id)) return fail(res, 404, 'Property not found');
  run('UPDATE staff SET name=?, role=?, phone=?, salary=?, property_id=?, active=? WHERE id=?', b.name, b.role, b.phone || '', int(b.salary), b.property_id || null, b.active == 0 || b.active === false ? 0 : 1, s.id);
  res.json({ ok: true });
});
r.post('/staff/:id/pay', (req, res) => {
  const s = one('SELECT * FROM staff WHERE id=? AND owner_id=?', req.params.id, req.user.id);
  if (!s) return fail(res, 404, 'Not found');
  const month = req.body?.month || thisMonth();
  const amount = int(req.body?.amount, s.salary);
  if (!amount) return fail(res, 400, 'Amount is required');
  run(`INSERT INTO expenses (owner_id,property_id,staff_id,category,amount,date,note) VALUES (?,?,?,'Salary',?,?,?)`,
    req.user.id, s.property_id, s.id, amount, req.body?.date || today(), `Salary – ${s.name} – ${monthLabel(month)}`);
  res.json({ ok: true });
});

// ===================== expenses =====================
r.get('/expenses', (req, res) => {
  const { month, property_id } = req.query;
  let sql = `SELECT e.*, p.name property_name FROM expenses e LEFT JOIN properties p ON p.id=e.property_id WHERE e.owner_id=?`;
  const params = [req.user.id];
  if (month) { sql += ' AND substr(e.date,1,7)=?'; params.push(month); }
  if (property_id) { sql += ' AND e.property_id=?'; params.push(property_id); }
  res.json(q(sql + ' ORDER BY e.date DESC, e.id DESC', ...params));
});
r.post('/expenses', (req, res) => {
  const { category, amount, date, note, property_id } = req.body || {};
  if (!category || !int(amount)) return fail(res, 400, 'Category and amount are required');
  if (property_id && !ownedProperty(req.user.id, property_id)) return fail(res, 404, 'Property not found');
  res.json({ id: run('INSERT INTO expenses (owner_id,property_id,category,amount,date,note) VALUES (?,?,?,?,?,?)',
    req.user.id, property_id || null, category, int(amount), date || today(), note || '').lastInsertRowid });
});
r.delete('/expenses/:id', (req, res) => {
  if (!run('DELETE FROM expenses WHERE id=? AND owner_id=?', req.params.id, req.user.id).changes) return fail(res, 404, 'Not found');
  res.json({ ok: true });
});

// ===================== reports =====================
r.get('/reports', (req, res) => {
  const months = Math.min(24, Math.max(1, int(req.query.months, 6)));
  const pid = req.query.property_id ? +req.query.property_id : null;
  if (pid && !ownedProperty(req.user.id, pid)) return fail(res, 404, 'Not found');
  const now = new Date();
  const list = Array.from({ length: months }, (_, i) => ymd(new Date(now.getFullYear(), now.getMonth() - (months - 1 - i), 1)).slice(0, 7));
  const pf = pid ? ' AND p.id=' + pid : '';
  const series = list.map(m => {
    // income = money actually received that month (cash basis); deposit adjustments excluded
    const income = one(`SELECT COALESCE(SUM(i.amount),0) s FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.status='paid'
      AND COALESCE(i.method,'')!='Deposit adjustment' AND substr(i.paid_at,1,7)=?${pf}`, req.user.id, m).s;
    const billed = one(`SELECT COALESCE(SUM(i.amount),0) s FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.month=?${pf}`, req.user.id, m).s;
    const expenses = one(`SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE owner_id=? AND substr(date,1,7)=?${pid ? ' AND property_id=' + pid : ''}`, req.user.id, m).s;
    return { month: m, income, billed, expenses, profit: income - expenses };
  });
  const from = list[0] + '-01';
  const byCategory = q(`SELECT category, SUM(amount) amount FROM expenses WHERE owner_id=? AND date>=?${pid ? ' AND property_id=' + pid : ''} GROUP BY category ORDER BY amount DESC`, req.user.id, from);
  const incomeByKind = q(`SELECT it.kind, SUM(it.amount) amount FROM invoice_items it JOIN invoices i ON i.id=it.invoice_id ${P_JOIN}
    WHERE p.owner_id=? AND i.status='paid' AND substr(i.paid_at,1,10)>=?${pf} GROUP BY it.kind ORDER BY amount DESC`, req.user.id, from);
  const t = today();
  const aging = one(`SELECT
      COALESCE(SUM(CASE WHEN i.due_date>=? THEN i.amount END),0) not_due,
      COALESCE(SUM(CASE WHEN i.due_date<? AND julianday(?)-julianday(i.due_date)<=30 THEN i.amount END),0) d0_30,
      COALESCE(SUM(CASE WHEN julianday(?)-julianday(i.due_date)>30 THEN i.amount END),0) d30plus
    FROM invoices i ${P_JOIN} WHERE p.owner_id=? AND i.status!='paid'${pf}`, t, t, t, t, req.user.id);
  const defaulters = q(`SELECT u.name, u.phone, rm.room_no, SUM(i.amount) amount, MIN(i.due_date) oldest FROM invoices i ${P_JOIN} JOIN users u ON u.id=t.guest_id
    WHERE p.owner_id=? AND i.status!='paid' AND i.due_date<?${pf} GROUP BY t.id ORDER BY amount DESC LIMIT 10`, req.user.id, t);
  res.json({ series, byCategory, incomeByKind, aging, defaulters });
});

module.exports = r;
