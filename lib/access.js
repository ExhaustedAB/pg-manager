const { one } = require('./util');

const fail = (res, code, msg) => res.status(code).json({ error: msg });
const SESSION_DAYS = +process.env.SESSION_DAYS || 60;

// Sections a team member (manager, warden, accountant…) can be given access to
const MODULES = ['properties', 'guests', 'billing', 'leads', 'complaints', 'tasks', 'documents', 'gate', 'food', 'staff', 'expenses', 'reports', 'notices'];

/**
 * auth('owner') lets in owners AND their team members; req.ownerId is always the owner whose data is used,
 * and req.can(module) says whether this user may use that section.
 */
function auth(role) {
  return async (req, res, next) => {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    // sessions last SESSION_DAYS (default 60) from login
    const cutoff = new Date(Date.now() - SESSION_DAYS * 864e5).toISOString().slice(0, 19).replace('T', ' ');
    const user = token && await one(`SELECT u.id,u.name,u.email,u.phone,u.role,u.owner_id,u.permissions FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at > ?`, token, cutoff);
    if (!user) return fail(res, 401, 'Please log in');
    req.token = token;
    const ok = !role || user.role === role || (role === 'owner' && user.role === 'staff');
    if (!ok) return fail(res, 403, 'Not allowed');
    req.user = user;
    if (user.role === 'owner' || user.role === 'staff') {
      const perms = user.role === 'owner' ? MODULES : String(user.permissions || '').split(',').filter(m => MODULES.includes(m));
      req.ownerId = user.role === 'owner' ? user.id : user.owner_id;
      req.perms = perms;
      req.can = (m) => user.role === 'owner' || perms.includes(m);
    }
    next();
  };
}
const ownerOnly = (req, res, next) => (req.user.role === 'owner' ? next() : fail(res, 403, 'Only the owner can do this'));
const need = (m) => (req, res, next) => (req.can(m) ? next() : fail(res, 403, "You don't have access to this section"));

// Which section each owner API path belongs to. Unknown paths are owner-only (safe default).
function moduleFor(method, path) {
  const get = method === 'GET';
  const rules = [
    [/^\/dashboard$/, 'any'],
    [/^\/properties$/, get ? 'any' : 'properties'],
    [/^\/properties\/\d+\/rooms$/, get ? 'any' : 'properties'],
    [/^\/properties\/\d+\/electricity$/, 'billing'],
    [/^\/properties\/\d+\/(menu|meals)$/, 'food'],
    [/^\/(properties|rooms|photos)(\/|$)/, 'properties'],
    [/^\/guests$/, get ? 'any' : 'guests'],
    [/^\/tenancies\/\d+\/charges$/, 'billing'],
    [/^\/(guests|tenancies)(\/|$)/, 'guests'],
    [/^\/(invoices|invoice-items)(\/|$)/, 'billing'],
    [/^\/complaints(\/|$)/, 'complaints'],
    [/^\/documents(\/|$)/, 'documents'],
    [/^\/(visitors|attendance|outpasses)(\/|$)/, 'gate'],
    [/^\/staff$/, get ? 'any' : 'staff'],
    [/^\/staff(\/|$)/, 'staff'],
    [/^\/expenses(\/|$)/, 'expenses'],
    [/^\/(reports|export|feedback)(\/|$)/, 'reports'],
    [/^\/notices(\/|$)/, 'notices'],
    [/^\/leads(\/|$)/, 'leads'],
    [/^\/tasks(\/|$)/, 'tasks'],
  ];
  for (const [re, m] of rules) if (re.test(path)) return m;
  return 'owner';
}
function ownerGuard(req, res, next) {
  const m = moduleFor(req.method, req.path);
  if (m === 'any' || (m === 'owner' ? req.user.role === 'owner' : req.can(m))) return next();
  return fail(res, 403, m === 'owner' ? 'Only the owner can do this' : "You don't have access to this section");
}

// numeric ids only — anything else can never match a row
const id = (v) => (/^\d{1,9}$/.test(String(v ?? '')) ? Number(v) : -1);

// ownership checks — every owner route goes through one of these
const ownedProperty = (ownerId, pid) => one('SELECT * FROM properties WHERE id=? AND owner_id=?', id(pid), ownerId);
const ownedRoom = (ownerId, rid) => one('SELECT r.* FROM rooms r JOIN properties p ON p.id=r.property_id WHERE r.id=? AND p.owner_id=?', id(rid), ownerId);
const ownedTenancy = (ownerId, tid) => one(`SELECT t.*, r.property_id FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE t.id=? AND p.owner_id=?`, id(tid), ownerId);
const ownedInvoice = (ownerId, iid) => one(`SELECT i.*, t.guest_id FROM invoices i JOIN tenancies t ON t.id=i.tenancy_id JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE i.id=? AND p.owner_id=?`, id(iid), ownerId);
// a guest "belongs" to an owner if they have (or had) a stay in one of the owner's properties
const ownedGuest = (ownerId, guestId) => one(`SELECT u.* FROM users u WHERE u.id=? AND u.role='guest' AND (u.owner_id=? OR EXISTS (
  SELECT 1 FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id WHERE t.guest_id=u.id AND p.owner_id=?))`, id(guestId), ownerId, ownerId);

const activeTenancy = (guestId) => one(`
  SELECT t.*, r.room_no, r.room_type, r.property_id, p.name property_name, p.address, p.city, p.upi_id, p.house_rules,
         p.notice_period_days, p.owner_id, o.name owner_name, o.phone owner_phone
  FROM tenancies t JOIN rooms r ON r.id=t.room_id JOIN properties p ON p.id=r.property_id JOIN users o ON o.id=p.owner_id
  WHERE t.guest_id=? AND t.status='active'`, guestId);

module.exports = { MODULES, moduleFor, ownerGuard, ownerOnly, need, fail, auth, id, ownedProperty, ownedRoom, ownedTenancy, ownedInvoice, ownedGuest, activeTenancy };
