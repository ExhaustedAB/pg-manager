const { db, NOW } = require('../db');

const q = (sql, ...p) => db.q(sql, ...p);
const one = (sql, ...p) => db.one(sql, ...p);
const run = (sql, ...p) => db.run(sql, ...p);
const insert = (sql, ...p) => db.insert(sql, ...p);
const tx = (fn) => db.tx(fn);

// Local-time date helpers (YYYY-MM-DD / YYYY-MM). Server TZ can be set with the TZ env var (e.g. Asia/Kolkata).
const ymd = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const today = () => ymd();
const thisMonth = () => today().slice(0, 7);
const addDays = (dateStr, n) => { const d = new Date(dateStr + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
const nextMonth = (m) => { const [y, mo] = m.split('-').map(Number); return ymd(new Date(y, mo, 1)).slice(0, 7); };
const monthLabel = (m) => new Date(m + '-01T00:00:00').toLocaleString('en-IN', { month: 'long', year: 'numeric' });
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

module.exports = { db, NOW, q, one, run, insert, tx, ymd, today, thisMonth, addDays, daysBetween, nextMonth, monthLabel, inr };
