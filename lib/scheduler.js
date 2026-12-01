// Background jobs: auto-generate monthly rent, late fees, reminders. Runs on startup and hourly
// (and is also triggered by /api/health at most once an hour, so a free host woken by an uptime
// pinger keeps billing on schedule). Every job is idempotent, so running it often is safe.
const { q, thisMonth } = require('./util');
const billing = require('./billing');

let running = null, lastRun = 0;

async function runJobs() {
  const month = thisMonth();
  let invoices = 0;
  for (const p of await q('SELECT id FROM properties WHERE auto_invoice=1')) invoices += await billing.generateMonth(month, { propertyId: p.id });
  const lateFees = await billing.applyLateFees();
  const reminders = await billing.sendReminders();
  if (invoices || lateFees || reminders) console.log(`[scheduler] invoices:${invoices} late-fees:${lateFees} reminders:${reminders}`);
  return { invoices, lateFees, reminders };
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
