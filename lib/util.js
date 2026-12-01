const { db } = require('../db');

const q = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

// Local-time date helpers (YYYY-MM-DD / YYYY-MM)
const ymd = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const today = () => ymd();
const thisMonth = () => today().slice(0, 7);
const addDays = (dateStr, n) => { const d = new Date(dateStr + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
const nextMonth = (m) => { const [y, mo] = m.split('-').map(Number); return ymd(new Date(y, mo, 1)).slice(0, 7); };
const monthLabel = (m) => new Date(m + '-01T00:00:00').toLocaleString('en-IN', { month: 'long', year: 'numeric' });
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { db, q, one, run, ymd, today, thisMonth, addDays, daysBetween, nextMonth, monthLabel, inr, tx };
