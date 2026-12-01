// Public (no login) endpoints: property listing pages, their photos, owner logos and the enquiry form.
const express = require('express');
const { q, one, insert } = require('../lib/util');
const { fail, id } = require('../lib/access');
const { notify } = require('../lib/notify');

const r = express.Router();

const listed = (slug) => one(`SELECT p.id, p.owner_id, p.name, p.address, p.city, p.description, p.amenities, p.contact_phone, p.gender, p.house_rules, p.slug,
    u.brand_name, u.brand_color, (u.logo IS NOT NULL) has_logo, u.name owner_name
  FROM properties p JOIN users u ON u.id=p.owner_id WHERE p.slug=? AND p.listed=1`, String(slug || '').toLowerCase());

r.get('/listing/:slug', async (req, res) => {
  const p = await listed(req.params.slug);
  if (!p) return fail(res, 404, 'This listing is not available');
  const rooms = await q(`SELECT r.room_type, r.capacity, r.rent, COUNT(*) rooms,
      SUM(r.capacity - (SELECT COUNT(*) FROM tenancies t WHERE t.room_id=r.id AND t.status='active')) vacant_beds
    FROM rooms r WHERE r.property_id=? GROUP BY r.room_type, r.capacity, r.rent ORDER BY r.rent`, p.id);
  const photos = (await q('SELECT id FROM property_photos WHERE property_id=? ORDER BY id', p.id)).map(x => x.id);
  const { id: _, ...pub } = p;
  res.json({ ...pub, rooms, photos, owner_id: p.owner_id });
});

r.get('/photos/:id', async (req, res) => {
  const ph = await one('SELECT ph.mime, ph.content FROM property_photos ph JOIN properties p ON p.id=ph.property_id WHERE ph.id=? AND p.listed=1', id(req.params.id));
  if (!ph) return res.status(404).end();
  res.setHeader('Content-Type', ph.mime);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.end(Buffer.from(ph.content));
});

r.get('/logo/:ownerId', async (req, res) => {
  const u = await one(`SELECT logo, logo_mime FROM users WHERE id=? AND role='owner' AND logo IS NOT NULL`, id(req.params.ownerId));
  if (!u) return res.status(404).end();
  res.setHeader('Content-Type', u.logo_mime);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.end(Buffer.from(u.logo));
});

// simple in-memory limit: 5 enquiries per visitor per hour
const hits = new Map();
function limited(ip) {
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k);
  return list.length > 5;
}

r.post('/listing/:slug/enquiry', async (req, res) => {
  const p = await listed(req.params.slug);
  if (!p) return fail(res, 404, 'This listing is not available');
  const b = req.body || {};
  if (b.website) return res.json({ ok: true });          // honeypot field: bots fill it, people never see it
  if (limited(req.ip)) return fail(res, 429, 'Too many enquiries — please call instead');
  const name = String(b.name || '').trim().slice(0, 80), phone = String(b.phone || '').replace(/[^\d+ ]/g, '').slice(0, 20);
  if (!name || phone.replace(/\D/g, '').length < 10) return fail(res, 400, 'Please enter your name and a valid mobile number');
  const move = /^\d{4}-\d{2}-\d{2}$/.test(b.move_in_date || '') ? b.move_in_date : null;
  await insert(`INSERT INTO leads (owner_id,property_id,name,phone,email,source,room_pref,move_in_date,notes) VALUES (?,?,?,?,?,'website',?,?,?)`,
    p.owner_id, p.id, name, phone, String(b.email || '').slice(0, 120), String(b.room_pref || '').slice(0, 60), move, String(b.message || '').slice(0, 1000));
  await notify(p.owner_id, { title: `New enquiry for ${p.name}: ${name}`, body: `${phone}${b.room_pref ? ' · ' + b.room_pref : ''}${move ? ' · from ' + move : ''}`, link: '#/leads' });
  res.json({ ok: true });
});

module.exports = r;
