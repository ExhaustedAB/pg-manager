const { one } = require('./util');

const fail = (res, code, msg) => res.status(code).json({ error: msg });

function auth(role) {
  return async (req, res, next) => {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const user = token && await one(`SELECT u.id,u.name,u.email,u.phone,u.role,u.owner_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?`, token);
    if (!user) return fail(res, 401, 'Please log in');
    if (role && user.role !== role) return fail(res, 403, 'Not allowed');
    req.user = user;
    next();
  };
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

module.exports = { fail, auth, id, ownedProperty, ownedRoom, ownedTenancy, ownedInvoice, ownedGuest, activeTenancy };
