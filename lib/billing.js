const { q, one, run, insert, tx, NOW, today, addDays, daysBetween, monthLabel, inr } = require('./util');
const { notify } = require('./notify');

const tenancyInfo = (tid) => one(`SELECT t.*, r.room_no, r.property_id, p.due_day, p.owner_id, p.name property_name
  FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE t.id=?`, tid);

async function recalc(invoiceId, ex = { run }) {
  await ex.run('UPDATE invoices SET amount=(SELECT COALESCE(SUM(amount),0) FROM invoice_items WHERE invoice_id=?) WHERE id=?', invoiceId, invoiceId);
}

function dueDateFor(month, dueDay, startDate) {
  const d = `${month}-${String(Math.min(28, Math.max(1, dueDay || 5))).padStart(2, '0')}`;
  // first month: due on move-in date if that is later than the regular due day
  return startDate && startDate.slice(0, 7) === month && startDate > d ? startDate : d;
}

/** Returns the rent invoice for a tenancy + month, creating it (with its rent line) if needed. */
async function ensureRentInvoice(tenancyId, month, { notifyGuest = true } = {}) {
  const existing = await one('SELECT * FROM invoices WHERE tenancy_id=? AND month=? AND is_rent=1', tenancyId, month);
  if (existing) return { invoice: existing, created: false };
  const t = await tenancyInfo(tenancyId);
  const due = dueDateFor(month, t.due_day, t.start_date);
  const id = await tx(async (x) => {
    // ON CONFLICT: if the scheduler and a person create the same bill at the same moment, only one wins
    const id = await x.insert('INSERT INTO invoices (tenancy_id,month,is_rent,due_date) VALUES (?,?,1,?) ON CONFLICT (tenancy_id, month) WHERE is_rent = 1 DO NOTHING', tenancyId, month, due);
    if (!id) return null;
    await x.run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'rent',?,?)`, id, `Rent – ${monthLabel(month)} (Room ${t.room_no})`, t.rent);
    if (t.food_charge > 0) await x.run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'food',?,?)`, id, `Food / mess – ${monthLabel(month)}`, t.food_charge);
    await recalc(id, x);
    return id;
  });
  if (!id) return { invoice: await one('SELECT * FROM invoices WHERE tenancy_id=? AND month=? AND is_rent=1', tenancyId, month), created: false };
  if (notifyGuest) await notify(t.guest_id, { title: `Rent for ${monthLabel(month)}: ${inr(t.rent + (t.food_charge || 0))}`, body: `Due on ${due}. Pay from the Rent page.`, link: '#/rent', key: `inv-created:${id}` });
  return { invoice: await one('SELECT * FROM invoices WHERE id=?', id), created: true };
}

/**
 * Add a charge to a tenancy for a month. Goes on that month's rent invoice if it is still unpaid;
 * otherwise a separate supplementary bill is created so paid invoices are never changed.
 */
async function addCharge(tenancyId, month, kind, description, amount) {
  amount = Math.round(+amount);
  if (!amount) return null;
  const t = await tenancyInfo(tenancyId);
  let inv = await one(`SELECT * FROM invoices WHERE tenancy_id=? AND month=? AND status='due' ORDER BY is_rent DESC LIMIT 1`, tenancyId, month);
  if (!inv && t.status === 'active' && !(await one('SELECT 1 x FROM invoices WHERE tenancy_id=? AND month=? AND is_rent=1', tenancyId, month))) {
    inv = (await ensureRentInvoice(tenancyId, month, { notifyGuest: false })).invoice;
    if (inv.status !== 'due') inv = null;
  }
  if (!inv) {
    const id = await insert('INSERT INTO invoices (tenancy_id,month,is_rent,due_date) VALUES (?,?,0,?)', tenancyId, month, addDays(today(), 7));
    inv = await one('SELECT * FROM invoices WHERE id=?', id);
  }
  await run('INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,?,?,?)', inv.id, kind, description, amount);
  await recalc(inv.id);
  await notify(t.guest_id, { title: `New charge: ${description}`, body: `${inr(amount)} added to your bill for ${monthLabel(month)}.`, link: '#/rent' });
  return inv.id;
}

/** Create rent invoices for every active tenancy of an owner (or of one property) for a month. */
async function generateMonth(month, { ownerId, propertyId } = {}) {
  let sql = `SELECT t.id FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE t.status='active' AND substr(t.start_date,1,7) <= ?`;
  const params = [month];
  if (ownerId) { sql += ' AND p.owner_id=?'; params.push(ownerId); }
  if (propertyId) { sql += ' AND p.id=?'; params.push(propertyId); }
  let created = 0;
  for (const t of await q(sql, ...params)) if ((await ensureRentInvoice(t.id, month)).created) created++;
  return created;
}

/** Late fees: recomputed daily for unpaid invoices past due date + grace days. */
async function applyLateFees(onDate = today()) {
  const rows = await q(`SELECT i.id, i.due_date, i.month, t.guest_id, p.late_fee_type, p.late_fee_amount, p.late_fee_cap, p.grace_days
    FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
    WHERE i.status='due' AND i.is_rent=1 AND p.late_fee_type!='none' AND p.late_fee_amount>0`);
  let changed = 0;
  for (const i of rows) {
    const daysLate = daysBetween(i.due_date, onDate) - i.grace_days;
    if (daysLate <= 0) continue;
    let fee = i.late_fee_type === 'flat' ? i.late_fee_amount : i.late_fee_amount * daysLate;
    if (i.late_fee_type === 'per_day' && i.late_fee_cap > 0) fee = Math.min(fee, i.late_fee_cap);
    const item = await one(`SELECT * FROM invoice_items WHERE invoice_id=? AND kind='late_fee'`, i.id);
    const desc = i.late_fee_type === 'flat' ? 'Late payment fee' : `Late fee (${daysLate} day${daysLate > 1 ? 's' : ''} × ${inr(i.late_fee_amount)})`;
    if (!item) {
      await run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'late_fee',?,?)`, i.id, desc, fee);
      await notify(i.guest_id, { title: 'Late fee added', body: `Your rent for ${monthLabel(i.month)} is overdue. A late fee has been added.`, link: '#/rent', key: `latefee:${i.id}` });
    } else if (item.description === 'Late fee waived') continue;
    else if (item.amount !== fee) await run('UPDATE invoice_items SET amount=?, description=? WHERE id=?', fee, desc, item.id);
    else continue;
    await recalc(i.id); changed++;
  }
  return changed;
}

/**
 * Rent reminders: 3 days before due, on the due date, then every 3 days while overdue.
 * Uses date ranges rather than exact days, so a reminder missed while the server was asleep
 * (free hosting) is sent when it wakes up — still only once per milestone.
 */
function reminderMilestone(daysUntilDue) {
  if (daysUntilDue > 3) return null;
  if (daysUntilDue > 0) return ['pre3', 'in ' + daysUntilDue + ' day' + (daysUntilDue > 1 ? 's' : '')];
  if (daysUntilDue > -3) return ['due', daysUntilDue === 0 ? 'today' : 'now'];
  const od = Math.floor(-daysUntilDue / 3) * 3;
  return ['od' + od, `overdue by ${-daysUntilDue} days`];
}
async function sendReminders(onDate = today()) {
  const rows = await q(`SELECT i.*, t.guest_id, p.owner_id, u.name guest_name FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id
    JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id JOIN users u ON u.id=t.guest_id WHERE i.status='due'`);
  let sent = 0;
  for (const i of rows) {
    const d = daysBetween(onDate, i.due_date);
    const m = reminderMilestone(d);
    if (!m) continue;
    const title = d > 0 ? `Rent due ${m[1]}: ${inr(i.amount)}` : d === 0 ? `Rent due today: ${inr(i.amount)}` : d > -3 ? `Rent is due: ${inr(i.amount)}` : `Rent ${m[1]}: ${inr(i.amount)}`;
    if (await notify(i.guest_id, { title, body: `${monthLabel(i.month)} bill. Please pay from the Rent page.`, link: '#/rent', key: `remind:${i.id}:${m[0]}` })) sent++;
    if (d <= -3) await notify(i.owner_id, { title: `${i.guest_name}'s rent is overdue`, body: `${inr(i.amount)} for ${monthLabel(i.month)}`, link: '#/rent?status=overdue&month=', key: `owner-od:${i.id}`, external: false });
  }
  return sent;
}

async function markPaid(invoiceId, { method, ref }) {
  await run(`UPDATE invoices SET status='paid', method=COALESCE(?,method,'Cash'), payment_ref=COALESCE(?,payment_ref), paid_at=${NOW} WHERE id=?`, method || null, ref || null, invoiceId);
  const i = await one('SELECT i.*, t.guest_id FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id WHERE i.id=?', invoiceId);
  await notify(i.guest_id, { title: `Payment received: ${inr(i.amount)}`, body: `Thank you! Your ${monthLabel(i.month)} bill is paid. Receipt is available on the Rent page.`, link: '#/rent', key: `paid:${invoiceId}:${i.paid_at}` });
}

/**
 * Booking advance: recorded as its own paid bill (money received now) and subtracted from the first rent bill.
 */
async function recordAdvance(tenancyId, amount, method, ref) {
  amount = Math.round(+amount);
  if (!(amount > 0)) return;
  const t = await tenancyInfo(tenancyId);
  const month = t.start_date.slice(0, 7);
  await tx(async (x) => {
    const adv = await x.insert(`INSERT INTO invoices (tenancy_id,month,is_rent,due_date,status,method,payment_ref,paid_at) VALUES (?,?,0,?,'paid',?,?,${NOW})`, tenancyId, month, t.start_date, method || 'Cash', ref || null);
    await x.run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'advance','Booking advance',?)`, adv, amount);
    await recalc(adv, x);
  });
  const first = (await ensureRentInvoice(tenancyId, month, { notifyGuest: false })).invoice;
  if (first.status === 'due') {
    await run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'advance','Less: booking advance received',?)`, first.id, -amount);
    await recalc(first.id);
  }
}

module.exports = { recordAdvance, recalc, ensureRentInvoice, addCharge, generateMonth, applyLateFees, sendReminders, reminderMilestone, markPaid, tenancyInfo };
