const { q, one, run, today, addDays, daysBetween, monthLabel, inr, tx } = require('./util');
const { notify } = require('./notify');

const tenancyInfo = (tid) => one(`SELECT t.*, r.room_no, r.property_id, p.due_day, p.owner_id, p.name property_name
  FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE t.id=?`, tid);

function recalc(invoiceId) {
  run('UPDATE invoices SET amount=(SELECT COALESCE(SUM(amount),0) FROM invoice_items WHERE invoice_id=?) WHERE id=?', invoiceId, invoiceId);
}

function dueDateFor(month, dueDay, startDate) {
  const d = `${month}-${String(Math.min(28, Math.max(1, dueDay || 5))).padStart(2, '0')}`;
  // first month: due on move-in date if that is later than the regular due day
  return startDate && startDate.slice(0, 7) === month && startDate > d ? startDate : d;
}

/** Returns the rent invoice for a tenancy + month, creating it (with its rent line) if needed. */
function ensureRentInvoice(tenancyId, month, { notifyGuest = true } = {}) {
  const existing = one('SELECT * FROM invoices WHERE tenancy_id=? AND month=? AND is_rent=1', tenancyId, month);
  if (existing) return { invoice: existing, created: false };
  const t = tenancyInfo(tenancyId);
  const due = dueDateFor(month, t.due_day, t.start_date);
  const id = tx(() => {
    const id = run('INSERT INTO invoices (tenancy_id,month,is_rent,due_date) VALUES (?,?,1,?)', tenancyId, month, due).lastInsertRowid;
    run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'rent',?,?)`, id, `Rent – ${monthLabel(month)} (Room ${t.room_no})`, t.rent);
    recalc(id);
    return id;
  });
  if (notifyGuest) notify(t.guest_id, { title: `Rent for ${monthLabel(month)}: ${inr(t.rent)}`, body: `Due on ${due}. Pay from the Rent page.`, link: '#/rent', key: `inv-created:${id}` });
  return { invoice: one('SELECT * FROM invoices WHERE id=?', id), created: true };
}

/**
 * Add a charge to a tenancy for a month. Goes on that month's rent invoice if it is still unpaid;
 * otherwise a separate supplementary bill is created so paid invoices are never changed.
 */
function addCharge(tenancyId, month, kind, description, amount) {
  amount = Math.round(+amount);
  if (!amount) return null;
  const t = tenancyInfo(tenancyId);
  let inv = one(`SELECT * FROM invoices WHERE tenancy_id=? AND month=? AND status='due' ORDER BY is_rent DESC LIMIT 1`, tenancyId, month);
  if (!inv && t.status === 'active' && !one('SELECT 1 FROM invoices WHERE tenancy_id=? AND month=? AND is_rent=1', tenancyId, month)) {
    inv = ensureRentInvoice(tenancyId, month, { notifyGuest: false }).invoice;
  }
  if (!inv) {
    const due = addDays(today(), 7);
    const id = run('INSERT INTO invoices (tenancy_id,month,is_rent,due_date) VALUES (?,?,0,?)', tenancyId, month, due).lastInsertRowid;
    inv = one('SELECT * FROM invoices WHERE id=?', id);
  }
  run('INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,?,?,?)', inv.id, kind, description, amount);
  recalc(inv.id);
  notify(t.guest_id, { title: `New charge: ${description}`, body: `${inr(amount)} added to your bill for ${monthLabel(month)}.`, link: '#/rent' });
  return inv.id;
}

/** Create rent invoices for every active tenancy of an owner (or of one property) for a month. */
function generateMonth(month, { ownerId, propertyId } = {}) {
  let sql = `SELECT t.id FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE t.status='active' AND substr(t.start_date,1,7) <= ?`;
  const params = [month];
  if (ownerId) { sql += ' AND p.owner_id=?'; params.push(ownerId); }
  if (propertyId) { sql += ' AND p.id=?'; params.push(propertyId); }
  let created = 0;
  for (const t of q(sql, ...params)) if (ensureRentInvoice(t.id, month).created) created++;
  return created;
}

/** Late fees: recomputed daily for unpaid invoices past due date + grace days. */
function applyLateFees(onDate = today()) {
  const rows = q(`SELECT i.id, i.due_date, i.month, t.guest_id, p.late_fee_type, p.late_fee_amount, p.late_fee_cap, p.grace_days
    FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE i.status='due' AND i.is_rent=1 AND p.late_fee_type!='none' AND p.late_fee_amount>0`);
  let changed = 0;
  for (const i of rows) {
    const daysLate = daysBetween(i.due_date, onDate) - i.grace_days;
    if (daysLate <= 0) continue;
    let fee = i.late_fee_type === 'flat' ? i.late_fee_amount : i.late_fee_amount * daysLate;
    if (i.late_fee_type === 'per_day' && i.late_fee_cap > 0) fee = Math.min(fee, i.late_fee_cap);
    const item = one(`SELECT * FROM invoice_items WHERE invoice_id=? AND kind='late_fee'`, i.id);
    const desc = i.late_fee_type === 'flat' ? 'Late payment fee' : `Late fee (${daysLate} day${daysLate > 1 ? 's' : ''} × ${inr(i.late_fee_amount)})`;
    if (!item) {
      run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'late_fee',?,?)`, i.id, desc, fee);
      notify(i.guest_id, { title: 'Late fee added', body: `Your rent for ${monthLabel(i.month)} is overdue. A late fee has been added.`, link: '#/rent', key: `latefee:${i.id}` });
    } else if (item.amount !== fee) run('UPDATE invoice_items SET amount=?, description=? WHERE id=?', fee, desc, item.id);
    else continue;
    recalc(i.id); changed++;
  }
  return changed;
}

/** Rent reminders: 3 days before due, on the due date, then every 3 days while overdue. */
function sendReminders(onDate = today()) {
  const rows = q(`SELECT i.*, t.guest_id, p.owner_id, u.name guest_name FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id
    JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id JOIN users u ON u.id=t.guest_id WHERE i.status='due'`);
  let sent = 0;
  for (const i of rows) {
    const d = daysBetween(onDate, i.due_date); // days until due (negative = overdue)
    let key = null, title;
    if (d === 3) { key = 'pre3'; title = `Rent due in 3 days: ${inr(i.amount)}`; }
    else if (d === 0) { key = 'due'; title = `Rent due today: ${inr(i.amount)}`; }
    else if (d < 0 && (-d) % 3 === 0) { key = 'od' + (-d); title = `Rent overdue by ${-d} days: ${inr(i.amount)}`; }
    if (!key) continue;
    if (notify(i.guest_id, { title, body: `${monthLabel(i.month)} bill. Please pay from the Rent page.`, link: '#/rent', key: `remind:${i.id}:${key}` })) sent++;
    if (d < 0 && d === -3) notify(i.owner_id, { title: `${i.guest_name}'s rent is 3 days overdue`, body: inr(i.amount), link: '#/rent?status=due', key: `owner-od:${i.id}`, external: false });
  }
  return sent;
}

function markPaid(invoiceId, { method, ref }) {
  run(`UPDATE invoices SET status='paid', method=COALESCE(?,method,'Cash'), payment_ref=COALESCE(?,payment_ref), paid_at=datetime('now') WHERE id=?`, method || null, ref || null, invoiceId);
  const i = one('SELECT i.*, t.guest_id FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id WHERE i.id=?', invoiceId);
  notify(i.guest_id, { title: `Payment received: ${inr(i.amount)}`, body: `Thank you! Your ${monthLabel(i.month)} bill is paid. Receipt is available on the Rent page.`, link: '#/rent', key: `paid:${invoiceId}` });
}

module.exports = { recalc, ensureRentInvoice, addCharge, generateMonth, applyLateFees, sendReminders, markPaid, tenancyInfo };
