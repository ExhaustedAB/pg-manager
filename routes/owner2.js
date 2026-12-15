// Owner features added in v3: leads & bookings, listing photos, tasks, attendance & outpasses,
// team access, branding, feedback results and accountant exports.
const express = require('express');
const crypto = require('crypto');
const { hashPassword } = require('../db');
const { q, one, run, insert, tx, NOW, today, addDays, monthLabel, inr } = require('../lib/util');
const { fail, auth, ownerGuard, id, MODULES, ownedProperty, ownedGuest } = require('../lib/access');
const { notify } = require('../lib/notify');
const { sniff } = require('../lib/files');

const r = express.Router();
r.use(auth('owner'), ownerGuard);

const int = (v, d = 0) => (Number.isFinite(+v) && v !== '' && v != null ? Math.round(+v) : d);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

// ===================== leads (enquiries → bookings) =====================
const LEAD_STATUS = ['new', 'contacted', 'visit', 'booked', 'lost'];
const LEAD_SOURCES = ['website', 'walk-in', 'phone', 'whatsapp', 'referral', 'broker', 'online portal', 'other'];
r.get('/leads', async (req, res) => {
  res.json({ sources: LEAD_SOURCES, items: await q(`SELECT l.*, p.name property_name FROM leads l LEFT JOIN properties p ON p.id=l.property_id
    WHERE l.owner_id=? ORDER BY CASE l.status WHEN 'new' THEN 0 WHEN 'visit' THEN 1 WHEN 'contacted' THEN 2 WHEN 'booked' THEN 3 ELSE 4 END, l.id DESC LIMIT 500`, req.ownerId) });
});
async function leadValues(req, b) {
  if (b.property_id && !(await ownedProperty(req.ownerId, b.property_id))) throw Object.assign(new Error('Property not found'), { status: 404 });
  return [b.property_id ? id(b.property_id) : null, String(b.name || '').trim(), b.phone || '', b.email || '', LEAD_SOURCES.includes(b.source) ? b.source : 'other',
    b.room_pref || '', int(b.budget) || null, isDate(b.move_in_date) ? b.move_in_date : null, b.notes || ''];
}
r.post('/leads', async (req, res) => {
  const v = await leadValues(req, req.body || {});
  if (!v[1]) return fail(res, 400, 'Name is required');
  res.json({ id: await insert('INSERT INTO leads (owner_id,property_id,name,phone,email,source,room_pref,budget,move_in_date,notes) VALUES (?,?,?,?,?,?,?,?,?,?)', req.ownerId, ...v) });
});
r.put('/leads/:id', async (req, res) => {
  const l = await one('SELECT * FROM leads WHERE id=? AND owner_id=?', id(req.params.id), req.ownerId);
  if (!l) return fail(res, 404, 'Not found');
  const b = { ...l, ...req.body };
  const v = await leadValues(req, b);
  if (!LEAD_STATUS.includes(b.status)) return fail(res, 400, 'Bad status');
  await run(`UPDATE leads SET property_id=?, name=?, phone=?, email=?, source=?, room_pref=?, budget=?, move_in_date=?, notes=?, status=?, visit_on=?, updated_at=${NOW} WHERE id=?`,
    ...v, b.status, isDate(b.visit_on) ? b.visit_on : null, l.id);
  res.json({ ok: true });
});
r.delete('/leads/:id', async (req, res) => {
  if (!(await run('DELETE FROM leads WHERE id=? AND owner_id=?', id(req.params.id), req.ownerId)).changes) return fail(res, 404, 'Not found');
  res.json({ ok: true });
});

// ===================== listing photos =====================
r.get('/properties/:id/photos', async (req, res) => {
  if (!(await ownedProperty(req.ownerId, req.params.id))) return fail(res, 404, 'Not found');
  res.json(await q('SELECT id FROM property_photos WHERE property_id=? ORDER BY id', id(req.params.id)));
});
r.post('/properties/:id/photos', async (req, res) => {
  if (!(await ownedProperty(req.ownerId, req.params.id))) return fail(res, 404, 'Not found');
  const buf = Buffer.from(String(req.body?.data || '').replace(/^data:[^,]*,/, ''), 'base64');
  if (buf.length > 3 * 1024 * 1024) return fail(res, 400, 'Photo is larger than 3 MB');
  const t = sniff(buf);
  if (!t || !t[0].startsWith('image/')) return fail(res, 400, 'Only JPG, PNG or WEBP photos');
  if ((await one('SELECT COUNT(*) c FROM property_photos WHERE property_id=?', id(req.params.id))).c >= 12) return fail(res, 400, 'Up to 12 photos per property');
  res.json({ id: await insert('INSERT INTO property_photos (property_id,mime,content) VALUES (?,?,?)', id(req.params.id), t[0], buf) });
});
r.delete('/photos/:id', async (req, res) => {
  const ph = await one('SELECT ph.id FROM property_photos ph JOIN properties p ON p.id=ph.property_id WHERE ph.id=? AND p.owner_id=?', id(req.params.id), req.ownerId);
  if (!ph) return fail(res, 404, 'Not found');
  await run('DELETE FROM property_photos WHERE id=?', ph.id);
  res.json({ ok: true });
});

// ===================== tasks & facility maintenance =====================
r.get('/tasks', async (req, res) => {
  const mine = req.user.role === 'staff' && !req.can('staff') ? ' AND s.user_id=' + req.user.id : '';
  res.json(await q(`SELECT tk.*, s.name staff_name, p.name property_name FROM tasks tk LEFT JOIN staff s ON s.id=tk.staff_id LEFT JOIN properties p ON p.id=tk.property_id
    WHERE tk.owner_id=?${mine} ORDER BY CASE tk.status WHEN 'done' THEN 1 ELSE 0 END, tk.due_date NULLS LAST, tk.id DESC LIMIT 300`, req.ownerId));
});
async function taskValues(req, b) {
  if (b.property_id && !(await ownedProperty(req.ownerId, b.property_id))) throw Object.assign(new Error('Property not found'), { status: 404 });
  if (b.staff_id && !(await one('SELECT 1 x FROM staff WHERE id=? AND owner_id=?', id(b.staff_id), req.ownerId))) throw Object.assign(new Error('Staff not found'), { status: 404 });
  if (b.complaint_id && !(await one('SELECT 1 x FROM complaints c JOIN properties p ON p.id=c.property_id WHERE c.id=? AND p.owner_id=?', id(b.complaint_id), req.ownerId)))
    throw Object.assign(new Error('Complaint not found'), { status: 404 });
  return [b.property_id ? id(b.property_id) : null, String(b.title || '').trim(), b.details || '', b.staff_id ? id(b.staff_id) : null,
    b.complaint_id ? id(b.complaint_id) : null, isDate(b.due_date) ? b.due_date : null, Math.max(0, int(b.repeat_days)) || null];
}
async function tellAssignee(staffId, title, due) {
  const s = staffId && await one('SELECT user_id FROM staff WHERE id=?', staffId);
  if (s?.user_id) await notify(s.user_id, { title: `New task: ${title}`, body: due ? `Due ${due}` : '', link: '#/tasks' });
}
r.post('/tasks', async (req, res) => {
  const v = await taskValues(req, req.body || {});
  if (!v[1]) return fail(res, 400, 'Title is required');
  const tid = await insert('INSERT INTO tasks (owner_id,property_id,title,details,staff_id,complaint_id,due_date,repeat_days) VALUES (?,?,?,?,?,?,?,?)', req.ownerId, ...v);
  if (v[4]) await run(`UPDATE complaints SET status='in_progress', updated_at=${NOW} WHERE id=? AND status='open'`, v[4]);
  await tellAssignee(v[3], v[1], v[5]);
  res.json({ id: tid });
});
r.put('/tasks/:id', async (req, res) => {
  const t = await one('SELECT * FROM tasks WHERE id=? AND owner_id=?', id(req.params.id), req.ownerId);
  if (!t) return fail(res, 404, 'Not found');
  const b = { ...t, ...req.body };
  if (!['open', 'in_progress', 'done'].includes(b.status)) return fail(res, 400, 'Bad status');
  const v = await taskValues(req, b);
  const nowDone = b.status === 'done' && t.status !== 'done';
  await run(`UPDATE tasks SET property_id=?, title=?, details=?, staff_id=?, complaint_id=?, due_date=?, repeat_days=?, status=?, done_at=CASE WHEN ?::int=1 THEN ${NOW} ELSE done_at END WHERE id=?`,
    ...v, b.status, nowDone ? 1 : 0, t.id);
  let next = null;
  if (nowDone && t.repeat_days) { // recurring maintenance: schedule the next one
    const due = addDays(t.due_date && t.due_date > today() ? t.due_date : today(), t.repeat_days);
    next = await insert('INSERT INTO tasks (owner_id,property_id,title,details,staff_id,due_date,repeat_days) VALUES (?,?,?,?,?,?,?)', req.ownerId, t.property_id, t.title, t.details, t.staff_id, due, t.repeat_days);
    await tellAssignee(t.staff_id, t.title, due);
  }
  if (nowDone && t.complaint_id) {
    const c = await one('SELECT * FROM complaints WHERE id=?', t.complaint_id);
    if (c && c.status !== 'resolved') {
      await run(`UPDATE complaints SET status='resolved', resolved_at=${NOW}, updated_at=${NOW} WHERE id=?`, c.id);
      await notify(c.guest_id, { title: `Complaint resolved: ${c.category}`, body: 'Please rate how it was handled.', link: '#/complaints' });
    }
  }
  res.json({ ok: true, next });
});
r.delete('/tasks/:id', async (req, res) => {
  if (!(await run('DELETE FROM tasks WHERE id=? AND owner_id=?', id(req.params.id), req.ownerId)).changes) return fail(res, 404, 'Not found');
  res.json({ ok: true });
});

// ===================== attendance & outpasses =====================
r.get('/outpasses', async (req, res) => {
  res.json(await q(`SELECT o.*, u.name guest_name, u.phone, p.name property_name,
      (SELECT r.room_no FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE t.guest_id=o.guest_id AND t.status='active' LIMIT 1) room_no
    FROM outpasses o JOIN users u ON u.id=o.guest_id JOIN properties p ON p.id=o.property_id
    WHERE p.owner_id=? ORDER BY CASE o.status WHEN 'pending' THEN 0 ELSE 1 END, o.from_date DESC LIMIT 200`, req.ownerId));
});
r.post('/outpasses/:id/:decision', async (req, res) => {
  const o = await one('SELECT o.* FROM outpasses o JOIN properties p ON p.id=o.property_id WHERE o.id=? AND p.owner_id=?', id(req.params.id), req.ownerId);
  if (!o) return fail(res, 404, 'Not found');
  if (o.status !== 'pending') return fail(res, 400, 'Already decided');
  const status = { approve: 'approved', reject: 'rejected' }[req.params.decision];
  if (!status) return fail(res, 400, 'Bad decision');
  await tx(async (x) => {
    await x.run(`UPDATE outpasses SET status=?, owner_note=?, decided_at=${NOW} WHERE id=?`, status, req.body?.note || '', o.id);
    if (status === 'approved' && o.kind === 'leave') {
      // away overnight: mark leave on the roll call and cancel meals (from tomorrow; today's food is already cooked)
      for (let d = o.from_date; d <= o.to_date; d = addDays(d, 1)) {
        await x.run(`INSERT INTO attendance (guest_id,date,property_id,status) VALUES (?,?,?,'leave') ON CONFLICT (guest_id,date) DO UPDATE SET status='leave'`, o.guest_id, d, o.property_id);
        if (d > today()) for (const meal of ['breakfast', 'lunch', 'dinner']) await x.run('INSERT INTO meal_skips (guest_id,date,meal) VALUES (?,?,?) ON CONFLICT DO NOTHING', o.guest_id, d, meal);
      }
    }
  });
  await notify(o.guest_id, { title: `${o.kind === 'leave' ? 'Leave' : 'Outpass'} ${status}`, body: `${o.from_date}${o.to_date !== o.from_date ? ' to ' + o.to_date : ''}${req.body?.note ? ' — ' + req.body.note : ''}`, link: '#/leave' });
  res.json({ ok: true });
});
r.get('/attendance', async (req, res) => {
  const p = await ownedProperty(req.ownerId, req.query.property_id);
  if (!p) return fail(res, 404, 'Property not found');
  const date = isDate(req.query.date) ? req.query.date : today();
  res.json({ date, guests: await q(`SELECT u.id guest_id, u.name, r.room_no, a.status,
      (SELECT o.kind FROM outpasses o WHERE o.guest_id=u.id AND o.status='approved' AND ? BETWEEN o.from_date AND o.to_date LIMIT 1) away
    FROM tenancies t JOIN users u ON u.id=t.guest_id JOIN rooms r ON r.id=t.room_id
    LEFT JOIN attendance a ON a.guest_id=u.id AND a.date=?
    WHERE r.property_id=? AND t.status='active' ORDER BY r.room_no, u.name`, date, date, p.id) });
});
r.post('/attendance', async (req, res) => {
  const p = await ownedProperty(req.ownerId, req.body?.property_id);
  if (!p) return fail(res, 404, 'Property not found');
  const date = req.body?.date;
  if (!isDate(date) || date > today()) return fail(res, 400, 'Attendance can be marked for today or earlier');
  const allowed = new Set((await q(`SELECT t.guest_id FROM tenancies t JOIN rooms r ON r.id=t.room_id WHERE r.property_id=? AND t.status='active'`, p.id)).map(g => g.guest_id));
  let n = 0;
  await tx(async (x) => {
    for (const m of req.body?.marks || []) {
      if (!allowed.has(+m.guest_id) || !['present', 'absent', 'leave'].includes(m.status)) continue;
      await x.run(`INSERT INTO attendance (guest_id,date,property_id,status) VALUES (?,?,?,?) ON CONFLICT (guest_id,date) DO UPDATE SET status=excluded.status, marked_at=${NOW}`, +m.guest_id, date, p.id, m.status);
      n++;
    }
  });
  res.json({ saved: n });
});

// ===================== team access (logins for staff) =====================
r.get('/team', async (req, res) => {
  res.json({ modules: MODULES, members: await q(`SELECT s.id staff_id, s.name, s.role, s.phone, u.id user_id, u.email, u.permissions
    FROM staff s LEFT JOIN users u ON u.id=s.user_id WHERE s.owner_id=? AND s.active=1 ORDER BY s.name`, req.ownerId) });
});
r.post('/team/:staffId', async (req, res) => {
  const s = await one('SELECT * FROM staff WHERE id=? AND owner_id=?', id(req.params.staffId), req.ownerId);
  if (!s) return fail(res, 404, 'Staff not found');
  const perms = (req.body?.permissions || []).filter(m => MODULES.includes(m)).join(',');
  if (s.user_id) {
    await run('UPDATE users SET permissions=?, name=? WHERE id=?', perms, s.name, s.user_id);
    return res.json({ ok: true });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(res, 400, 'Enter a valid email for their login');
  if (await one('SELECT 1 x FROM users WHERE email=?', email)) return fail(res, 400, 'That email already has an account');
  const tempPassword = crypto.randomBytes(5).toString('hex');
  const uid = await insert(`INSERT INTO users (name,email,phone,password_hash,role,owner_id,permissions) VALUES (?,?,?,?,'staff',?,?)`, s.name, email, s.phone || '', hashPassword(tempPassword), req.ownerId, perms);
  await run('UPDATE staff SET user_id=? WHERE id=?', uid, s.id);
  res.json({ ok: true, tempPassword });
});
// owner sets a fresh temporary password for a guest (guests can't reset by email without it)
r.post('/guests/:guestId/reset-password', async (req, res) => {
  const g = await ownedGuest(req.ownerId, req.params.guestId);
  if (!g) return fail(res, 404, 'Guest not found');
  const tempPassword = crypto.randomBytes(4).toString('hex');
  await tx(async (x) => {
    await x.run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(tempPassword), g.id);
    await x.run('DELETE FROM sessions WHERE user_id=?', g.id);
  });
  res.json({ ok: true, email: g.email, tempPassword });
});
r.post('/team/:staffId/reset-password', async (req, res) => {
  const s = await one('SELECT * FROM staff WHERE id=? AND owner_id=?', id(req.params.staffId), req.ownerId);
  const u = s?.user_id && await one('SELECT id, email, password_hash FROM users WHERE id=?', s.user_id);
  if (!u || String(u.password_hash).startsWith('disabled:')) return fail(res, 404, 'This person has no active login');
  const tempPassword = crypto.randomBytes(5).toString('hex');
  await tx(async (x) => {
    await x.run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(tempPassword), u.id);
    await x.run('DELETE FROM sessions WHERE user_id=?', u.id);
  });
  res.json({ ok: true, email: u.email, tempPassword });
});
r.delete('/team/:staffId', async (req, res) => {
  const s = await one('SELECT * FROM staff WHERE id=? AND owner_id=?', id(req.params.staffId), req.ownerId);
  if (!s?.user_id) return fail(res, 404, 'Not found');
  await tx(async (x) => {
    await x.run('DELETE FROM sessions WHERE user_id=?', s.user_id);
    await x.run(`UPDATE users SET permissions='', password_hash='disabled:' || md5(random()::text) WHERE id=?`, s.user_id);
  });
  res.json({ ok: true });
});

// ===================== branding (white label) =====================
r.get('/branding', async (req, res) => {
  const u = await one('SELECT brand_name, brand_color, (logo IS NOT NULL) has_logo FROM users WHERE id=?', req.ownerId);
  res.json(u);
});
r.put('/branding', async (req, res) => {
  const b = req.body || {};
  const color = /^#[0-9a-fA-F]{6}$/.test(b.brand_color || '') ? b.brand_color : null;
  await run('UPDATE users SET brand_name=?, brand_color=? WHERE id=?', String(b.brand_name || '').slice(0, 60) || null, color, req.ownerId);
  if (b.logo === null) await run('UPDATE users SET logo=NULL, logo_mime=NULL WHERE id=?', req.ownerId);
  else if (b.logo) {
    const buf = Buffer.from(String(b.logo).replace(/^data:[^,]*,/, ''), 'base64');
    const t = sniff(buf);
    if (!t || !t[0].startsWith('image/') || buf.length > 1024 * 1024) return fail(res, 400, 'Logo must be a JPG, PNG or WEBP under 1 MB');
    await run('UPDATE users SET logo=?, logo_mime=? WHERE id=?', buf, t[0], req.ownerId);
  }
  res.json({ ok: true });
});

// ===================== feedback results =====================
r.get('/feedback', async (req, res) => {
  const from = addDays(today(), -180);
  const avg = await one(`SELECT COUNT(*) n, ROUND(AVG(overall)::numeric,1) overall, ROUND(AVG(food)::numeric,1) food, ROUND(AVG(cleanliness)::numeric,1) cleanliness,
      ROUND(AVG(staff)::numeric,1) staff, ROUND(AVG(wifi)::numeric,1) wifi
    FROM feedback f JOIN properties p ON p.id=f.property_id WHERE p.owner_id=? AND f.created_at>=?`, req.ownerId, from);
  const complaints = await one(`SELECT ROUND(AVG(c.rating)::numeric,1) rating, COUNT(c.rating) rated,
      ROUND(AVG(EXTRACT(EPOCH FROM (c.resolved_at::timestamp - c.created_at::timestamp))/3600)::numeric,1) hours_to_resolve
    FROM complaints c JOIN properties p ON p.id=c.property_id WHERE p.owner_id=? AND c.created_at>=? AND c.resolved_at IS NOT NULL`, req.ownerId, from);
  const recent = await q(`SELECT f.month, f.overall, f.food, f.cleanliness, f.staff, f.wifi, f.comment, u.name guest_name, p.name property_name
    FROM feedback f JOIN properties p ON p.id=f.property_id JOIN users u ON u.id=f.guest_id WHERE p.owner_id=? ORDER BY f.id DESC LIMIT 20`, req.ownerId);
  res.json({ avg, complaints, recent });
});

// ===================== accountant export (CSV) =====================
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;            // stop spreadsheet formula injection
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const sendCsv = (res, name, rows) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send('﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'));
};
r.get('/export/:kind', async (req, res) => {
  const from = isDate(req.query.from) ? req.query.from : addDays(today(), -30), to = isDate(req.query.to) ? req.query.to : today();
  if (req.params.kind === 'invoices') {
    const rows = await q(`SELECT i.id, i.month, i.created_at, i.due_date, u.name guest, rm.room_no, p.name property, it.kind, it.description, it.amount item_amount,
        i.amount total, i.status, i.method, i.payment_ref, i.paid_at
      FROM invoices i JOIN invoice_items it ON it.invoice_id=i.id JOIN tenancies t ON t.id=i.tenancy_id JOIN users u ON u.id=t.guest_id
      JOIN rooms rm ON rm.id=t.room_id JOIN properties p ON p.id=rm.property_id
      WHERE p.owner_id=? AND substr(i.created_at,1,10) BETWEEN ? AND ? ORDER BY i.id, it.id`, req.ownerId, from, to);
    return sendCsv(res, `bills-${from}-to-${to}.csv`, [['Bill no', 'For month', 'Created', 'Due date', 'Guest', 'Room', 'Property', 'Line type', 'Description', 'Line amount', 'Bill total', 'Status', 'Paid via', 'Reference', 'Paid on'],
      ...rows.map(r => [r.id, r.month, r.created_at, r.due_date, r.guest, r.room_no, r.property, r.kind, r.description, r.item_amount, r.total, r.status, r.method, r.payment_ref, r.paid_at])]);
  }
  if (req.params.kind === 'payments') {
    const rows = await q(`SELECT i.paid_at, i.id, u.name guest, rm.room_no, p.name property, i.month, i.amount, i.method, i.payment_ref
      FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id JOIN users u ON u.id=t.guest_id JOIN rooms rm ON rm.id=t.room_id JOIN properties p ON p.id=rm.property_id
      WHERE p.owner_id=? AND i.status='paid' AND substr(i.paid_at,1,10) BETWEEN ? AND ? ORDER BY i.paid_at`, req.ownerId, from, to);
    return sendCsv(res, `payments-${from}-to-${to}.csv`, [['Paid on', 'Bill no', 'Guest', 'Room', 'Property', 'For month', 'Amount', 'Paid via', 'Reference'],
      ...rows.map(r => [r.paid_at, r.id, r.guest, r.room_no, r.property, r.month, r.amount, r.method, r.payment_ref])]);
  }
  if (req.params.kind === 'expenses') {
    const rows = await q(`SELECT e.date, e.category, e.amount, e.note, p.name property FROM expenses e LEFT JOIN properties p ON p.id=e.property_id
      WHERE e.owner_id=? AND e.date BETWEEN ? AND ? ORDER BY e.date`, req.ownerId, from, to);
    return sendCsv(res, `expenses-${from}-to-${to}.csv`, [['Date', 'Category', 'Amount', 'Note', 'Property'], ...rows.map(r => [r.date, r.category, r.amount, r.note, r.property || 'All'])]);
  }
  fail(res, 404, 'Unknown export');
});

// ===================== sample data (owner only: unknown paths default to owner-only in ownerGuard) =====================
const sample = require('../lib/seed');
r.get('/sample', async (req, res) => res.json({ loaded: await sample.hasSample(req.ownerId) }));
r.post('/sample', async (req, res) => res.json(await sample.loadSample(req.ownerId)));
r.delete('/sample', async (req, res) => res.json(await sample.removeSample(req.ownerId)));

module.exports = r;
