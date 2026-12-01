// Background jobs: auto-generate monthly rent, late fees, reminders. Runs on startup and hourly;
// every job is idempotent so running it many times a day is safe.
const { q, thisMonth } = require('./util');
const billing = require('./billing');

function runJobs() {
  const month = thisMonth();
  let invoices = 0;
  for (const p of q('SELECT id FROM properties WHERE auto_invoice=1')) invoices += billing.generateMonth(month, { propertyId: p.id });
  const lateFees = billing.applyLateFees();
  const reminders = billing.sendReminders();
  if (invoices || lateFees || reminders) console.log(`[scheduler] invoices:${invoices} late-fees:${lateFees} reminders:${reminders}`);
  return { invoices, lateFees, reminders };
}

function start() {
  try { runJobs(); } catch (e) { console.error('[scheduler]', e); }
  setInterval(() => { try { runJobs(); } catch (e) { console.error('[scheduler]', e); } }, 60 * 60 * 1000).unref();
}

module.exports = { start, runJobs };
