const crypto = require('crypto');
const { hashPassword } = require('../db');
const { q, one, run, insert, tx, ymd, thisMonth, monthLabel } = require('./util');
const { recalc } = require('./billing');

/**
 * Builds a complete, realistic PG for an owner: rooms, 10 guests with 6 months of bills, staff, salaries,
 * expenses, menu, notices, complaints, visitors, leads, tasks, leave requests, renewals and feedback.
 * Used for the local demo account and for "Load sample data" in a real account (opts.sample = true).
 */
async function buildSample(x, owner, opts) {
  const now = new Date();
  const monthsAgo = (n) => ymd(new Date(now.getFullYear(), now.getMonth() - n, 1)).slice(0, 7);
  const day = (n) => ymd(new Date(now.getTime() + n * 86400000));
  const S = opts.sample ? 1 : 0;

  const prop = await x.insert(`INSERT INTO properties (owner_id,name,address,city,upi_id,due_day,late_fee_type,late_fee_amount,late_fee_cap,grace_days,electricity_rate,house_rules,is_sample)
    VALUES (?,?,?,?,?,5,'per_day',50,1000,2,9,?,?)`, owner, opts.propertyName, '12, 5th Cross, Koramangala', 'Bengaluru', opts.upi,
    'Gate closes at 11 PM.\nNo smoking or alcohol on the premises.\nVisitors allowed in common areas only, 9 AM – 9 PM.\nOne month notice required before moving out.', S);
  const room = (no, cap, rent, type) => x.insert('INSERT INTO rooms (property_id,room_no,capacity,rent,room_type) VALUES (?,?,?,?,?)', prop, no, cap, rent, type);
  const r101 = await room('101', 2, 8500, 'AC'), r102 = await room('102', 3, 6500, 'Non-AC'); await room('201', 1, 12000, 'AC');

  const guest = (name, phone) => x.insert(`INSERT INTO users (name,email,phone,password_hash,role,owner_id,is_sample) VALUES (?,?,?,?,'guest',?,?)`,
    name, opts.email(name), phone, opts.passwordHash, owner, S);
  const g1 = await guest(opts.mainGuest, '9876511111');
  const g2 = await guest('Arjun Mehta', '9876522222');
  const g3 = await guest('Karan Shah', '9876533333');

  const tenancy = (g, r, startMonth, rent, dep) => x.insert('INSERT INTO tenancies (guest_id,room_id,start_date,rent,deposit) VALUES (?,?,?,?,?)', g, r, startMonth + '-01', rent, dep);
  const t1 = await tenancy(g1, r101, monthsAgo(5), 8500, 17000);
  const t2 = await tenancy(g2, r102, monthsAgo(5), 6500, 13000);
  const t3 = await tenancy(g3, r102, monthsAgo(2), 6500, 13000);

  const invoice = async (t, m, rent, roomNo, paid, extra = []) => {
    const id = await x.insert(`INSERT INTO invoices (tenancy_id,month,is_rent,due_date,status,method,payment_ref,paid_at) VALUES (?,?,1,?,?,?,?,?)`,
      t, m, m + '-05', paid ? 'paid' : 'due', paid ? 'UPI' : null, paid ? 'UTR' + Math.floor(Math.random() * 1e9) : null, paid ? m + '-04 10:00:00' : null);
    await x.run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'rent',?,?)`, id, `Rent – ${monthLabel(m)} (Room ${roomNo})`, rent);
    for (const [kind, desc, amt] of extra) await x.run('INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,?,?,?)', id, kind, desc, amt);
    await recalc(id, x);
  };
  for (let n = 5; n >= 1; n--) {
    const m = monthsAgo(n);
    await invoice(t1, m, 8500, '101', true, [['electricity', `Electricity – ${monthLabel(m)} (Room 101)`, 650 + n * 40]]);
    await invoice(t2, m, 6500, '102', true);
    if (n <= 2) await invoice(t3, m, 6500, '102', n === 2);   // Karan didn't pay last month
  }
  const cur = thisMonth();
  await invoice(t1, cur, 8500, '101', false);
  await invoice(t2, cur, 6500, '102', true);
  await invoice(t3, cur, 6500, '102', false);

  // a fuller building: more rooms and guests who pay on time
  const extraRooms = [['103', 2, 7000, 'Non-AC'], ['202', 3, 6000, 'Non-AC'], ['203', 2, 8000, 'AC']];
  const names = ['Rohan Gupta', 'Vikram Rao', 'Siddharth Iyer', 'Aditya Kumar', 'Nikhil Joshi', 'Manish Verma', 'Rahul Das'];
  let n = 0;
  for (const [no, capacity, rent, type] of extraRooms) {
    const rid = await room(no, capacity, rent, type);
    for (let b = 0; b < capacity; b++, n++) {
      const name = names[n], since = 5 - (n % 4);
      const gid = await guest(name, '98765' + String(40000 + n * 1111).slice(-5));
      const tid = await tenancy(gid, rid, monthsAgo(since), rent, rent * 2);
      for (let m = since; m >= 0; m--) await invoice(tid, monthsAgo(m), rent, no, m > 0 || n % 3 !== 0);
    }
  }

  // expenses for the last 6 months
  const cats = [['Groceries', 9000], ['Electricity bill', 6500], ['Internet', 1500], ['Maintenance', 2000]];
  for (let k = 5; k >= 0; k--) {
    const m = monthsAgo(k);
    for (const [i, [c, a]] of cats.entries()) await x.run('INSERT INTO expenses (owner_id,property_id,category,amount,date) VALUES (?,?,?,?,?)', owner, prop, c, a + ((k * 7 + i * 3) % 5) * 300, `${m}-1${i}`);
  }
  const cook = await x.insert(`INSERT INTO staff (owner_id,property_id,name,role,phone,salary,joined_on) VALUES (?,?,?,?,?,?,?)`, owner, prop, 'Lakshmi', 'Cook', '9000011111', 12000, monthsAgo(8) + '-01');
  const guard = await x.insert(`INSERT INTO staff (owner_id,property_id,name,role,phone,salary,joined_on) VALUES (?,?,?,?,?,?,?)`, owner, prop, 'Ramesh', 'Security guard', '9000022222', 10000, monthsAgo(8) + '-01');
  for (let k = 5; k >= 1; k--) for (const [s, amt, name] of [[cook, 12000, 'Lakshmi'], [guard, 10000, 'Ramesh']])
    await x.run(`INSERT INTO expenses (owner_id,property_id,staff_id,category,amount,date,note) VALUES (?,?,?,'Salary',?,?,?)`, owner, prop, s, amt, `${monthsAgo(k)}-28`, `Salary – ${name} – ${monthLabel(monthsAgo(k))}`);

  // weekly menu
  const menu = {
    breakfast: ['Aloo paratha, curd', 'Poha, tea', 'Idli, sambar', 'Upma, chutney', 'Bread omelette', 'Dosa, chutney', 'Puri bhaji'],
    lunch: ['Veg biryani, raita', 'Rice, dal, aloo gobi', 'Rice, sambar, beans poriyal', 'Rajma chawal', 'Rice, dal, bhindi', 'Chole, rice, salad', 'Curd rice, pickle'],
    dinner: ['Chicken curry / paneer, roti', 'Roti, mixed veg, dal', 'Roti, paneer butter masala', 'Fried rice, manchurian', 'Roti, egg curry / dal fry', 'Pulao, kadhi', 'Roti, kadai veg'],
  };
  for (const [meal, list] of Object.entries(menu)) for (const [d, items] of list.entries()) await x.run('INSERT INTO menu (property_id,day,meal,items) VALUES (?,?,?,?)', prop, d, meal, items);

  await x.run('INSERT INTO notices (property_id,title,body) VALUES (?,?,?)', prop, 'Water tank cleaning', 'Water supply will be off on Sunday from 10am to 1pm for tank cleaning.');
  await x.run('INSERT INTO complaints (guest_id,property_id,category,description) VALUES (?,?,?,?)', g1, prop, 'WiFi', 'WiFi is very slow in room 101 during evenings.');
  await x.run(`INSERT INTO visitors (property_id,guest_id,visitor_name,phone,purpose,expected_on) VALUES (?,?,?,?,?,?)`, prop, g1, 'Rahul (brother)', '9123456789', 'Family visit', day(1));

  // listing details, leads, tasks, leave, renewals, feedback
  await x.run(`UPDATE properties SET listed=?, slug=?, gender='boys', contact_phone=?, description=?, amenities=? WHERE id=?`,
    opts.slug ? 1 : 0, opts.slug || null, opts.contactPhone || '',
    'Fully furnished PG for working professionals and students, 5 minutes from Forum Mall and the metro.\nHome-style North & South Indian food, daily housekeeping and 24×7 security.',
    'High-speed WiFi, AC rooms, 3 meals a day, Washing machine, Power backup, CCTV, Hot water, Housekeeping', prop);
  for (const [name, phone, source, status, pref, extra] of [
    ['Rohit Sharma', '9811100001', 'phone', 'contacted', '2-sharing AC', { budget: 9000, move: day(12) }],
    ['Ankit Jain', '9811100002', 'walk-in', 'visit', 'Single AC', { budget: 12500, move: day(5), visit: day(1) }],
    ['Sahil Khan', '9811100003', 'referral', 'lost', '3-sharing', { budget: 6000, note: 'Took a place closer to college' }],
    ['Varun Nair', '9811100004', 'website', 'new', '2-sharing Non-AC', { move: day(20), note: 'Joining a job in Koramangala next month' }],
  ]) await x.run(`INSERT INTO leads (owner_id,property_id,name,phone,source,status,room_pref,budget,move_in_date,visit_on,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    owner, prop, name, phone, source, status, pref, extra.budget || null, extra.move || null, extra.visit || null, extra.note || '');
  await x.run(`INSERT INTO tasks (owner_id,property_id,title,details,staff_id,due_date,repeat_days) VALUES (?,?,?,?,?,?,?)`, owner, prop, 'Water tank cleaning', 'Overhead + sump tank', guard, day(10), 90);
  await x.run(`INSERT INTO tasks (owner_id,property_id,title,details,staff_id,due_date) VALUES (?,?,?,?,?,?)`, owner, prop, 'Fix ceiling fan in room 102', 'Fan makes noise at high speed', guard, day(-1));
  await x.run(`INSERT INTO tasks (owner_id,property_id,title,due_date,repeat_days) VALUES (?,?,?,?,?)`, owner, prop, 'AC servicing – all rooms', day(25), 120);
  await x.run(`INSERT INTO outpasses (guest_id,property_id,kind,from_date,to_date,reason) VALUES (?,?,'leave',?,?,?)`, g2, prop, day(3), day(5), 'Sister’s wedding in Mysuru');
  await x.run('UPDATE tenancies SET agreement_end=? WHERE id=?', day(20), t2);
  await x.run('UPDATE tenancies SET agreement_end=? WHERE id=?', day(200), t1);
  const lastMonth = monthsAgo(1);
  for (const [g, o, f, c, s, w, comment] of [[g2, 4, 3, 4, 5, 3, 'Food could have more variety on weekdays.'], [g3, 5, 4, 5, 5, 4, 'Very clean, staff is friendly.']])
    await x.run(`INSERT INTO feedback (guest_id,property_id,month,overall,food,cleanliness,staff,wifi,comment,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, g, prop, lastMonth, o, f, c, s, w, comment, lastMonth + '-27 12:00:00');
  return { property_id: prop, main_guest_email: opts.email(opts.mainGuest) };
}

/** Local demo database: demo owner + the sample PG with the well-known demo logins (never in production). */
async function seed() {
  if ((await one('SELECT COUNT(*) c FROM users')).c > 0) return;
  await tx(async (x) => {
    const owner = await x.insert(`INSERT INTO users (name,email,phone,password_hash,role) VALUES (?,?,?,?,'owner')`,
      'Demo Owner', 'owner@demo.com', '9876500000', hashPassword('owner123'));
    const special = { 'Demo Guest': 'guest@demo.com' };
    await buildSample(x, owner, {
      sample: false, propertyName: 'Sunrise PG', upi: 'sunrisepg@upi', mainGuest: 'Demo Guest', slug: 'sunrise-pg', contactPhone: '9876500000',
      email: (name) => special[name] || name.split(' ')[0].toLowerCase() + '@demo.com', passwordHash: hashPassword('guest123'),
    });
    await x.run(`INSERT INTO notifications (user_id,title,body,link) VALUES (?,?,?,?)`, owner, 'Welcome to PG Manager 👋', 'Explore the demo property, or add your own from Properties.', '#/properties');
  });
}

// ---------------- sample data inside a real owner's account ----------------
const hasSample = async (ownerId) => !!(await one('SELECT 1 x FROM properties WHERE owner_id=? AND is_sample=1', ownerId));

async function loadSample(ownerId) {
  if (await hasSample(ownerId)) throw Object.assign(new Error('Sample data is already loaded'), { status: 400 });
  const owner = await one('SELECT phone FROM users WHERE id=?', ownerId);
  const password = crypto.randomBytes(4).toString('hex');
  // sample guests get unique, non-deliverable addresses (example.com is reserved for examples)
  const email = (name) => `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${ownerId}@example.com`;
  const r = await tx((x) => buildSample(x, ownerId, {
    sample: true, propertyName: 'Green Valley PG (sample)', upi: 'yourname@upi', mainGuest: 'Amit Verma', slug: null,
    contactPhone: owner?.phone || '', email, passwordHash: hashPassword(password),
  }));
  return { ...r, guest_login: { email: r.main_guest_email, password } };
}

/** Removes the sample property and everything in it (including anything added to it later). */
async function removeSample(ownerId) {
  const props = (await q('SELECT id FROM properties WHERE owner_id=? AND is_sample=1', ownerId)).map(p => p.id);
  if (!props.length) throw Object.assign(new Error('There is no sample data to remove'), { status: 404 });
  await tx(async (x) => {
    const ids = async (sql, ...p) => (await x.q(sql, ...p)).map(r => r.id);
    const rooms = await ids('SELECT id FROM rooms WHERE property_id = ANY(?::int[])', props);
    const tenancies = await ids('SELECT id FROM tenancies WHERE room_id = ANY(?::int[])', rooms);
    const guests = await ids(`SELECT id FROM users WHERE owner_id=? AND role='guest' AND is_sample=1`, ownerId);
    const staff = await x.q('SELECT id, user_id FROM staff WHERE property_id = ANY(?::int[])', props);
    const staffUsers = staff.map(s => s.user_id).filter(Boolean);
    const complaints = await ids('SELECT id FROM complaints WHERE property_id = ANY(?::int[])', props);
    for (const [sql, arg] of [
      ['DELETE FROM tasks WHERE property_id = ANY(?::int[])', props], ['DELETE FROM tasks WHERE complaint_id = ANY(?::int[])', complaints],
      ['DELETE FROM tasks WHERE staff_id = ANY(?::int[])', staff.map(s => s.id)],
      ['DELETE FROM leads WHERE property_id = ANY(?::int[])', props], ['DELETE FROM leads WHERE guest_id = ANY(?::int[])', guests],
      ['DELETE FROM complaints WHERE id = ANY(?::int[])', complaints], ['DELETE FROM complaints WHERE guest_id = ANY(?::int[])', guests],
      ['DELETE FROM feedback WHERE property_id = ANY(?::int[])', props], ['DELETE FROM feedback WHERE guest_id = ANY(?::int[])', guests],
      ['DELETE FROM outpasses WHERE property_id = ANY(?::int[])', props], ['DELETE FROM outpasses WHERE guest_id = ANY(?::int[])', guests],
      ['DELETE FROM attendance WHERE property_id = ANY(?::int[])', props], ['DELETE FROM attendance WHERE guest_id = ANY(?::int[])', guests],
      ['DELETE FROM visitors WHERE property_id = ANY(?::int[])', props], ['DELETE FROM visitors WHERE guest_id = ANY(?::int[])', guests],
      ['DELETE FROM meal_skips WHERE guest_id = ANY(?::int[])', guests], ['DELETE FROM documents WHERE guest_id = ANY(?::int[])', guests],
      ['DELETE FROM notifications WHERE user_id = ANY(?::int[])', [...guests, ...staffUsers]],
      ['DELETE FROM invoices WHERE tenancy_id = ANY(?::int[])', tenancies],
      ['DELETE FROM tenancies WHERE id = ANY(?::int[])', tenancies],
      ['DELETE FROM expenses WHERE property_id = ANY(?::int[])', props], ['DELETE FROM expenses WHERE staff_id = ANY(?::int[])', staff.map(s => s.id)],
      ['DELETE FROM staff WHERE property_id = ANY(?::int[])', props],
      ['DELETE FROM users WHERE id = ANY(?::int[])', [...guests, ...staffUsers]],
      ['DELETE FROM properties WHERE id = ANY(?::int[])', props],                       // rooms, menu, notices, photos, meter readings cascade
    ]) await x.run(sql, arg);
  });
  return { removed: true };
}

module.exports = { seed, buildSample, loadSample, removeSample, hasSample };
