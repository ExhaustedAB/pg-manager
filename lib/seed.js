const { hashPassword } = require('../db');
const { one, run, ymd, thisMonth, monthLabel } = require('./util');
const { recalc } = require('./billing');

function seed() {
  if (one('SELECT COUNT(*) c FROM users').c > 0) return;
  const now = new Date();
  const monthsAgo = (n) => ymd(new Date(now.getFullYear(), now.getMonth() - n, 1)).slice(0, 7);

  const owner = run(`INSERT INTO users (name,email,phone,password_hash,role) VALUES (?,?,?,?,'owner')`,
    'Demo Owner', 'owner@demo.com', '9876500000', hashPassword('owner123')).lastInsertRowid;
  const prop = run(`INSERT INTO properties (owner_id,name,address,city,upi_id,due_day,late_fee_type,late_fee_amount,late_fee_cap,grace_days,electricity_rate,house_rules)
    VALUES (?,?,?,?,?,5,'per_day',50,1000,2,9,?)`, owner, 'Sunrise PG', '12, 5th Cross, Koramangala', 'Bengaluru', 'sunrisepg@upi',
    'Gate closes at 11 PM.\nNo smoking or alcohol on the premises.\nVisitors allowed in common areas only, 9 AM – 9 PM.\nOne month notice required before moving out.').lastInsertRowid;
  const room = (no, cap, rent, type) => run('INSERT INTO rooms (property_id,room_no,capacity,rent,room_type) VALUES (?,?,?,?,?)', prop, no, cap, rent, type).lastInsertRowid;
  const r101 = room('101', 2, 8500, 'AC'), r102 = room('102', 3, 6500, 'Non-AC'); room('201', 1, 12000, 'AC');

  const guest = (name, email, phone, pw) => run(`INSERT INTO users (name,email,phone,password_hash,role,owner_id) VALUES (?,?,?,?,'guest',?)`,
    name, email, phone, hashPassword(pw), owner).lastInsertRowid;
  const g1 = guest('Demo Guest', 'guest@demo.com', '9876511111', 'guest123');
  const g2 = guest('Arjun Mehta', 'arjun@demo.com', '9876522222', 'guest123');
  const g3 = guest('Karan Shah', 'karan@demo.com', '9876533333', 'guest123');

  const tenancy = (g, r, startMonth, rent, dep) => run('INSERT INTO tenancies (guest_id,room_id,start_date,rent,deposit) VALUES (?,?,?,?,?)', g, r, startMonth + '-01', rent, dep).lastInsertRowid;
  const t1 = tenancy(g1, r101, monthsAgo(5), 8500, 17000);
  const t2 = tenancy(g2, r102, monthsAgo(5), 6500, 13000);
  const t3 = tenancy(g3, r102, monthsAgo(2), 6500, 13000);

  const invoice = (t, m, rent, room, paid, extra = []) => {
    const id = run(`INSERT INTO invoices (tenancy_id,month,is_rent,due_date,status,method,payment_ref,paid_at) VALUES (?,?,1,?,?,?,?,?)`,
      t, m, m + '-05', paid ? 'paid' : 'due', paid ? 'UPI' : null, paid ? 'UTR' + Math.floor(Math.random() * 1e9) : null, paid ? m + '-04 10:00:00' : null).lastInsertRowid;
    run(`INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,'rent',?,?)`, id, `Rent – ${monthLabel(m)} (Room ${room})`, rent);
    for (const [kind, desc, amt] of extra) run('INSERT INTO invoice_items (invoice_id,kind,description,amount) VALUES (?,?,?,?)', id, kind, desc, amt);
    recalc(id);
  };
  for (let n = 5; n >= 1; n--) {
    const m = monthsAgo(n);
    invoice(t1, m, 8500, '101', true, [['electricity', `Electricity – ${monthLabel(m)} (Room 101)`, 650 + n * 40]]);
    invoice(t2, m, 6500, '102', true);
    if (n <= 2) invoice(t3, m, 6500, '102', n === 2);   // Karan didn't pay last month
  }
  const cur = thisMonth();
  invoice(t1, cur, 8500, '101', false);
  invoice(t2, cur, 6500, '102', true);
  invoice(t3, cur, 6500, '102', false);

  // a fuller building: more rooms and guests who pay on time
  const extraRooms = [['103', 2, 7000, 'Non-AC'], ['202', 3, 6000, 'Non-AC'], ['203', 2, 8000, 'AC']];
  const names = ['Rohan Gupta', 'Vikram Rao', 'Siddharth Iyer', 'Aditya Kumar', 'Nikhil Joshi', 'Manish Verma', 'Rahul Das'];
  let n = 0;
  for (const [no, capacity, rent, type] of extraRooms) {
    const rid = room(no, capacity, rent, type);
    for (let b = 0; b < capacity; b++, n++) {
      const name = names[n], since = 5 - (n % 4);
      const gid = guest(name, name.split(' ')[0].toLowerCase() + '@demo.com', '98765' + String(40000 + n * 1111).slice(-5), 'guest123');
      const tid = tenancy(gid, rid, monthsAgo(since), rent, rent * 2);
      for (let m = since; m >= 0; m--) invoice(tid, monthsAgo(m), rent, no, m > 0 || n % 3 !== 0);
    }
  }

  // expenses for the last 6 months
  const cats = [['Groceries', 9000], ['Electricity bill', 6500], ['Internet', 1500], ['Maintenance', 2000]];
  for (let n = 5; n >= 0; n--) {
    const m = monthsAgo(n);
    cats.forEach(([c, a], i) => run('INSERT INTO expenses (owner_id,property_id,category,amount,date) VALUES (?,?,?,?,?)', owner, prop, c, a + ((n * 7 + i * 3) % 5) * 300, `${m}-1${i}`));
  }
  const cook = run(`INSERT INTO staff (owner_id,property_id,name,role,phone,salary,joined_on) VALUES (?,?,?,?,?,?,?)`, owner, prop, 'Lakshmi', 'Cook', '9000011111', 12000, monthsAgo(8) + '-01').lastInsertRowid;
  const guard = run(`INSERT INTO staff (owner_id,property_id,name,role,phone,salary,joined_on) VALUES (?,?,?,?,?,?,?)`, owner, prop, 'Ramesh', 'Security guard', '9000022222', 10000, monthsAgo(8) + '-01').lastInsertRowid;
  for (let n = 5; n >= 1; n--) for (const [s, amt, name] of [[cook, 12000, 'Lakshmi'], [guard, 10000, 'Ramesh']])
    run(`INSERT INTO expenses (owner_id,property_id,staff_id,category,amount,date,note) VALUES (?,?,?,'Salary',?,?,?)`, owner, prop, s, amt, `${monthsAgo(n)}-28`, `Salary – ${name} – ${monthLabel(monthsAgo(n))}`);

  // weekly menu
  const menu = {
    breakfast: ['Aloo paratha, curd', 'Poha, tea', 'Idli, sambar', 'Upma, chutney', 'Bread omelette', 'Dosa, chutney', 'Puri bhaji'],
    lunch: ['Veg biryani, raita', 'Rice, dal, aloo gobi', 'Rice, sambar, beans poriyal', 'Rajma chawal', 'Rice, dal, bhindi', 'Chole, rice, salad', 'Curd rice, pickle'],
    dinner: ['Chicken curry / paneer, roti', 'Roti, mixed veg, dal', 'Roti, paneer butter masala', 'Fried rice, manchurian', 'Roti, egg curry / dal fry', 'Pulao, kadhi', 'Roti, kadai veg'],
  };
  for (const [meal, list] of Object.entries(menu)) list.forEach((items, day) => run('INSERT INTO menu (property_id,day,meal,items) VALUES (?,?,?,?)', prop, day, meal, items));

  run('INSERT INTO notices (property_id,title,body) VALUES (?,?,?)', prop, 'Water tank cleaning', 'Water supply will be off on Sunday from 10am to 1pm for tank cleaning.');
  run('INSERT INTO complaints (guest_id,property_id,category,description) VALUES (?,?,?,?)', g1, prop, 'WiFi', 'WiFi is very slow in room 101 during evenings.');
  run(`INSERT INTO visitors (property_id,guest_id,visitor_name,phone,purpose,expected_on) VALUES (?,?,?,?,?,?)`, prop, g1, 'Rahul (brother)', '9123456789', 'Family visit', ymd(new Date(now.getTime() + 86400000)));
  run(`INSERT INTO notifications (user_id,title,body,link) VALUES (?,?,?,?)`, owner, 'Welcome to PG Manager 👋', 'Explore the demo property, or add your own from Properties.', '#/properties');
}

module.exports = { seed };
