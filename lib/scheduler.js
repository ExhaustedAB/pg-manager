// Background jobs: auto-generate monthly rent, late fees, reminders. Runs on startup and hourly
// (and is also triggered by /api/health at most once an hour, so a free host woken by an uptime
// pinger keeps billing on schedule). Every job is idempotent, so running it often is safe.
const { q, run, thisMonth } = require('./util');
const billing = require('./billing');

let running = null, lastRun = 0;

async function runJobs() {
  const month = thisMonth();
  let invoices = 0;
  for (const p of await q('SELECT id FROM properties WHERE auto_invoice=1')) invoices += await billing.generateMonth(month, { propertyId: p.id });
  const lateFees = await billing.applyLateFees();
  const reminders = await billing.sendReminders();
  await housekeeping();
  if (invoices || lateFees || reminders) console.log(`[scheduler] invoices:${invoices} late-fees:${lateFees} reminders:${reminders}`);
  return { invoices, lateFees, reminders };
}

const { notify } = require('./notify');
const { today, addDays } = require('./util');

// Agreement renewals (owner alerted 30 days ahead) and the monthly feedback prompt to guests
async function housekeeping() {
  // expired logins and used / old password-reset links
  const old = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 19).replace('T', ' ');
  await run('DELETE FROM sessions WHERE created_at < ?', old(+process.env.SESSION_DAYS || 60));
  await run('DELETE FROM password_resets WHERE created_at < ?', old(2));
  const soon = addDays(today(), 30);
  for (const t of await q(`SELECT t.id, t.agreement_end, u.name, r.room_no, p.owner_id FROM tenancies t JOIN users u ON u.id=t.guest_id
      JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id
      WHERE t.status='active' AND t.agreement_end IS NOT NULL AND t.agreement_end <= ?`, soon)) {
    await notify(t.owner_id, { title: `Agreement ending: ${t.name} (Room ${t.room_no})`, body: `Ends ${t.agreement_end}. Renew it or plan the move-out.`, link: '#/guests', key: `renew:${t.id}:${t.agreement_end}`, external: false });
  }
  if (+today().slice(8) >= 25) {
    const month = today().slice(0, 7);
    for (const g of await q(`SELECT t.guest_id FROM tenancies t WHERE t.status='active' AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.guest_id=t.guest_id AND f.month=?)`, month)) {
      await notify(g.guest_id, { title: 'How was your stay this month?', body: 'Rate food, cleanliness, staff and WiFi — it takes 20 seconds.', link: '#/feedback', key: `fb:${g.guest_id}:${month}`, external: false });
    }
  }
}

function kick() {
  if (running || Date.now() - lastRun < 55 * 60 * 1000) return running;
  lastRun = Date.now();
  running = runJobs().catch(e => console.error('[scheduler]', e)).finally(() => { running = null; });
  return running;
}

function start() {
  kick();
  setInterval(kick, 5 * 60 * 1000).unref();
}

module.exports = { start, runJobs, kick };
