NAV.owner = [['#/', 'Dashboard', 'any'], ['#/properties', 'Properties', 'any'], ['#/guests', 'Guests', 'guests'],
  ['#/leads', 'Leads & bookings', 'leads'], ['#/rent', 'Rent & bills', 'billing'], ['#/complaints', 'Complaints', 'complaints'],
  ['#/tasks', 'Tasks', 'tasks'], ['#/documents', 'Documents', 'documents'], ['#/gate', 'Gate & attendance', 'gate'],
  ['#/food', 'Food', 'food'], ['#/staff', 'Staff & team', 'staff'], ['#/expenses', 'Expenses', 'expenses'],
  ['#/reports', 'Reports', 'reports'], ['#/notices', 'Notices', 'notices'], ['#/account', 'Account', 'any']];

const EXPENSE_CATS = ['Groceries', 'Electricity bill', 'Water', 'Internet', 'Gas / LPG', 'Maintenance', 'Cleaning supplies', 'Salary', 'Building rent / lease', 'Property tax', 'Other'];
const propOptions = (props, sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + props.map(p => `<option value="${p.id}" ${p.id == sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
async function getProps() { store.props = await api('/owner/properties'); return store.props; }

// ===================== dashboard =====================
ROUTES.owner['/'] = async () => {
  const [d, complaints, toVerify] = await Promise.all([api('/owner/dashboard'), can('complaints') ? api('/owner/complaints') : [],
    can('billing') ? api('/owner/invoices?status=pending_verification') : []]);
  const occPct = d.beds ? Math.round(d.occupied / d.beds * 100) : 0;
  const open = complaints.filter(c => c.status !== 'resolved').slice(0, 4);
  const quick = [['#/guests', 'guestForm()', 'users', 'Add guest', 'guests'], ['#/rent?status=due', '', 'wallet', 'Collect rent', 'billing'],
    ['', 'expenseForm()', 'receipt', 'Add expense', 'expenses'], ['', 'taskForm()', 'check', 'New task', 'tasks'], ['', 'noticeForm()', 'megaphone', 'Post notice', 'notices'],
    ['', 'leadForm()', 'target', 'Add enquiry', 'leads']].filter(q => can(q[4]) && d.properties > 0);
  const attention = [['Open leads', '#/leads', d.newLeads, 'leads'], ['Leave and outpass requests', '#/gate', d.pendingOutpasses, 'gate'],
    ['Open tasks', '#/tasks', d.openTasks, 'tasks', d.overdueTasks ? `${d.overdueTasks} overdue` : ''], ['Documents to review', '#/documents', d.pendingDocs, 'documents'],
    ['Visitors inside now', '#/gate?tab=visitors', d.visitorsIn, 'gate'], ['Visitors expected today', '#/gate?tab=visitors', d.visitorsExpected, 'gate']].filter(x => can(x[3]));
  const cardHead = (title, link, label) => `<div class="card-h"><h2>${title}</h2>${link ? `<a href="${link}">${label}</a>` : ''}</div>`;
  shell(`<div class="topbar"><div><h1>Overview</h1><div class="muted">${monthName(d.month)} · ${d.properties} propert${d.properties === 1 ? 'y' : 'ies'} · ${d.beds} beds</div></div></div>
    ${quick.length ? `<div class="quick-actions">${quick.map(([h, fn, ic, l], n) => fn ? `<button class="btn sm${n === 0 ? ' primary' : ''}" onclick="quickAction('${fn}')">${icon(ic)}${l}</button>` : `<a class="btn sm" href="${h}">${icon(ic)}${l}</a>`).join('')}</div>` : ''}
    ${d.properties === 0 ? `<div class="card welcome"><h2>Set up your first property</h2><p class="muted">Add your property, then its rooms and guests. Or load a sample PG to see every feature with realistic data first.</p>
      <div class="row"><a class="btn primary" href="#/properties">Add a property</a>${isOwner() ? '<button class="btn" onclick="loadSampleData()">Load sample data</button>' : ''}</div></div>` : ''}
    <div class="kpis${d.showMoney ? '' : ' kpis-1'}">
      <a class="kpi hero" href="#/properties"><span class="kpi-ic">${icon('building')}</span><div class="kpi-l">Occupancy</div><div class="kpi-v">${occPct}%</div>
        <div class="meter" role="img" aria-label="${occPct}% occupied"><span style="width:${occPct}%"></span></div><div class="kpi-s">${d.occupied} of ${d.beds} beds filled · ${d.vacant} vacant</div></a>
      ${d.showMoney ? `<a class="kpi" href="#/rent"><span class="kpi-ic k-ok">${icon('wallet')}</span><div class="kpi-l">Collected in ${monthShort(d.month)}</div><div class="kpi-v">${inr(d.collected)}</div><div class="kpi-s">${inr(d.pending)} still to collect</div></a>
      <a class="kpi" href="#/rent?status=overdue&month="><span class="kpi-ic k-bad">${icon('clock')}</span><div class="kpi-l">Overdue</div><div class="kpi-v${d.overdue.amt ? ' bad-text' : ''}">${inr(d.overdue.amt)}</div><div class="kpi-s">${d.overdue.c} bill${d.overdue.c === 1 ? '' : 's'} past due date</div></a>
      <a class="kpi" href="#/reports"><span class="kpi-ic k-acc">${icon('chart')}</span><div class="kpi-l">Profit in ${monthShort(d.month)}</div><div class="kpi-v">${inr(d.collected - d.expenses)}</div><div class="kpi-s">after ${inr(d.expenses)} expenses</div></a>` : ''}
    </div>
    <div class="dash">
      <div class="dash-col">
        ${can('billing') ? `<div class="card">${cardHead(`Payments to confirm${toVerify.length ? ` <span class="count-n">${toVerify.length}</span>` : ''}`, '#/rent?status=pending_verification&month=', 'All bills')}
          ${toVerify.length ? toVerify.map(i => `<div class="li"><div><b>${esc(i.guest_name)}</b> <span class="muted">· Room ${esc(i.room_no)}</span><div class="muted small">${inr(i.amount)} · ${esc(i.method)} ref ${esc(i.payment_ref)}</div></div>
            <div class="row"><button class="btn sm primary" onclick="verifyPay(${i.id})">Confirm</button><button class="btn sm" onclick="rejectPay(${i.id})">Reject</button></div></div>`).join('')
            : '<p class="muted small">Nothing to confirm. When a guest says they have paid, it appears here.</p>'}</div>` : ''}
        ${can('complaints') ? `<div class="card">${cardHead(`Open complaints${d.openComplaints ? ` <span class="count-n">${d.openComplaints}</span>` : ''}`, '#/complaints', 'View all')}
          ${open.length ? open.map(c => `<div class="li"><div><b>${esc(c.category)}</b> <span class="muted">· ${esc(c.guest_name)}, Room ${esc(c.room_no)}</span><div class="muted small">${esc(c.description)}</div></div>${badge(c.status)}</div>`).join('')
            : '<p class="muted small">No open complaints.</p>'}</div>` : ''}
      </div>
      <div class="dash-col">
        ${attention.length || d.renewals.length || d.leaving.length ? `<div class="card">${cardHead('Needs attention')}
          ${attention.map(([l, h, n, , note]) => `<a class="li li-link" href="${h}"><span>${l}${note ? ` <span class="bad-text small">· ${note}</span>` : ''}</span><b class="${n ? 'num-strong' : 'muted'}">${n}</b></a>`).join('')}
          ${(can('guests') ? d.renewals : []).map(x => `<a class="li li-link" href="#/guests"><span>${esc(x.name)}, Room ${esc(x.room_no)} <span class="muted small">· agreement ends</span></span><b>${fmtDate(x.agreement_end)}</b></a>`).join('')}
          ${d.leaving.map(l => `<div class="li"><span>${esc(l.name)}, Room ${esc(l.room_no)} <span class="muted small">· moving out</span></span><b>${fmtDate(l.planned_exit_date)}</b></div>`).join('')}
        </div>` : ''}
        <div class="card">${cardHead("Tomorrow’s meals", '#/food', 'Menu')}
          <div class="meals">${MEALS.map(m => `<div><div class="meal-n">${d.meals[m]}</div><div class="muted small">${cap(m)}</div></div>`).join('')}</div>
          <p class="muted small">${fmtDate(d.tomorrow)} · counts guests who haven’t opted out</p></div>
      </div>
    </div>`);
};
async function verifyPay(id) { await api(`/owner/invoices/${id}/mark-paid`, { body: {} }); toast('Payment confirmed'); render(); }
async function rejectPay(id) { if (!await confirmBox('Reject this payment claim? It will go back to "Due" and the guest is notified.', { ok: 'Reject', danger: true })) return; await api(`/owner/invoices/${id}/reject`, { body: {} }); toast('Payment rejected'); render(); }

// ===================== properties & rooms =====================
ROUTES.owner['/properties'] = async () => {
  const props = await getProps();
  shell(`<div class="topbar"><h1>Properties</h1><button class="btn primary" onclick="propertyForm()">${icon('plus')} Add property</button></div>
    ${props.length ? `<div class="grid wide">${props.map(p => `<div class="card">
      <h2>${esc(p.name)}</h2><div class="muted">${esc(p.address)}${p.city ? ', ' + esc(p.city) : ''}</div>
      <p>${p.rooms} rooms · ${p.beds} beds · <b>${p.occupied}</b> occupied</p>
      <div class="muted small">Rent due day ${p.due_day}${p.auto_invoice ? ' · auto-billing on' : ''}${p.late_fee_type !== 'none' ? ` · late fee ${inr(p.late_fee_amount)}${p.late_fee_type === 'per_day' ? '/day' : ''}` : ''}${p.electricity_rate ? ` · electricity ₹${p.electricity_rate}/unit` : ''}</div>
      <div class="row" style="margin-top:.75rem"><a class="btn primary sm" href="#/properties/${p.id}">Rooms & beds</a>
        ${can('properties') ? `<button class="btn sm" onclick="photosManager(${p.id})">${icon('camera')} Photos</button>` : ''}
        ${p.listed && p.slug ? `<a class="btn sm" target="_blank" rel="noopener" href="/#/listing/${esc(p.slug)}">${icon('globe')} Public page</a>` : ''}
        <button class="btn sm" onclick="propertyForm(${p.id})">Settings</button></div></div>`).join('')}</div>`
      : `<div class="card">${empty('No properties yet. Add your PG, hostel or building to get started.')}</div>`}`);
};
function propertyForm(id) {
  const p = (store.props || []).find(x => x.id === id) || { due_day: 5, auto_invoice: 1, late_fee_type: 'none', notice_period_days: 30, grace_days: 0 };
  modal(p.id ? 'Property settings' : 'Add property', `
    <div class="field"><label>Property name</label><input name="name" required value="${esc(p.name)}" placeholder="e.g. Sunrise PG for Men"></div>
    <div class="field"><label>Address</label><input name="address" value="${esc(p.address)}"></div>
    <div class="two"><div class="field"><label>City</label><input name="city" value="${esc(p.city)}"></div>
      <div class="field"><label>UPI ID for rent</label><input name="upi_id" value="${esc(p.upi_id)}" placeholder="name@upi"></div></div>
    <h3>Billing</h3>
    <div class="two"><div class="field"><label>Rent due on day</label><input name="due_day" type="number" min="1" max="28" value="${p.due_day}"></div>
      <div class="field"><label>Electricity ₹ per unit</label><input name="electricity_rate" type="number" step="0.1" min="0" value="${p.electricity_rate || ''}" placeholder="0 = not charged"></div></div>
    <label class="check"><input type="checkbox" name="auto_invoice" ${p.auto_invoice ? 'checked' : ''}> Create rent bills automatically on the 1st of every month</label>
    <div class="two"><div class="field"><label>Late fee</label><select name="late_fee_type">${[['none', 'No late fee'], ['flat', 'One-time flat fee'], ['per_day', 'Per day']].map(([v, l]) => `<option value="${v}" ${p.late_fee_type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="field"><label>Late fee amount (₹)</label><input name="late_fee_amount" type="number" min="0" value="${p.late_fee_amount || ''}"></div></div>
    <div class="two"><div class="field"><label>Grace days after due date</label><input name="grace_days" type="number" min="0" value="${p.grace_days || 0}"></div>
      <div class="field"><label>Max late fee (per-day only, ₹)</label><input name="late_fee_cap" type="number" min="0" value="${p.late_fee_cap || ''}" placeholder="0 = no cap"></div></div>
    <h3>Agreement</h3>
    <div class="field"><label>Notice period (days)</label><input name="notice_period_days" type="number" min="0" value="${p.notice_period_days}"></div>
    <div class="field"><label>House rules (shown in the rental agreement)</label><textarea name="house_rules" rows="4">${esc(p.house_rules)}</textarea></div>
    <h3>Public listing page</h3>
    <p class="muted small">A page anyone can open to see photos, rooms, rent and free beds, and send you an enquiry (it arrives in Leads).</p>
    <label class="check"><input type="checkbox" name="listed" ${p.listed ? 'checked' : ''}> Show this property on a public page</label>
    <div class="field"><label>Page address</label><div class="row"><span class="muted small">${esc(location.origin)}/#/listing/</span><input name="slug" class="auto" value="${esc(p.slug || '')}" placeholder="sunrise-pg-koramangala"></div></div>
    <div class="two"><div class="field"><label>Who it's for</label><select name="gender">${[['any', 'Anyone'], ['boys', 'Boys'], ['girls', 'Girls'], ['co-living', 'Co-living']].map(([v, l]) => `<option value="${v}" ${p.gender === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="field"><label>Enquiry phone (call / WhatsApp)</label><input name="contact_phone" value="${esc(p.contact_phone || '')}" inputmode="tel"></div></div>
    <div class="field"><label>Description</label><textarea name="description" rows="3" placeholder="5 min from metro, home-style food, 24×7 security…">${esc(p.description || '')}</textarea></div>
    <div class="field"><label>Amenities (comma separated)</label><input name="amenities" value="${esc(p.amenities || '')}" placeholder="WiFi, AC, Meals, Laundry, Power backup, CCTV"></div>`,
    { wide: true, onSubmit: (d) => p.id ? api(`/owner/properties/${p.id}`, { method: 'PUT', body: d }) : api('/owner/properties', { body: d }) });
}

ROUTES.owner['/properties/(\\d+)'] = async (id) => {
  const [props, rooms] = await Promise.all([getProps(), api(`/owner/properties/${id}/rooms`)]);
  const p = props.find(x => x.id == id);
  if (!p) return shell(`<div class="card">${empty('Property not found')}</div>`);
  store.rooms = rooms;
  shell(`<div class="topbar"><div><a href="#/properties">← Properties</a><h1>${esc(p.name)}</h1><div class="muted">${p.beds - p.occupied} of ${p.beds} beds vacant</div></div>
      <div class="row"><button class="btn" onclick="guestForm(${p.id})">+ Add guest</button><button class="btn primary" onclick="roomForm(${p.id})">${icon('plus')} Add room</button></div></div>
    ${rooms.length ? `<div class="grid">${rooms.map(r => `<div class="room">
        <div class="row between"><h3>Room ${esc(r.room_no)}</h3><span class="badge info">${esc(r.room_type)}</span></div>
        <div class="muted">${inr(r.rent)}/bed · ${r.capacity}-sharing</div>
        <div class="beds">${Array.from({ length: r.capacity }, (_, i) => `<span class="bed ${i < r.occupants.length ? 'full' : ''}"></span>`).join('')}</div>
        <div class="small">${r.occupants.map(o => esc(o.name)).join(', ') || '<span class="muted">Empty</span>'}</div>
        <div class="row" style="margin-top:.5rem"><button class="btn sm" onclick="roomForm(${p.id}, ${r.id})">Edit</button>
          ${r.occupants.length < r.capacity ? `<button class="btn sm" onclick="guestForm(${p.id}, ${r.id})">+ Guest</button>` : ''}
          ${!r.occupants.length ? `<button class="btn sm danger" onclick="deleteRoom(${r.id})">Delete</button>` : ''}</div>
      </div>`).join('')}</div>` : `<div class="card">${empty('No rooms yet. Add rooms with their sharing type and rent.')}</div>`}`);
};
function roomForm(propId, roomId) {
  const r = (store.rooms || []).find(x => x.id === roomId) || {};
  modal(r.id ? `Edit room ${r.room_no}` : 'Add room', `
    ${r.id ? '' : `<div class="field"><label>Room number</label><input name="room_no" required></div>`}
    <div class="two"><div class="field"><label>Beds (sharing)</label><input name="capacity" type="number" min="1" value="${r.capacity || 2}" required></div>
      <div class="field"><label>Rent per bed / month (₹)</label><input name="rent" type="number" min="0" value="${r.rent || ''}" required></div></div>
    <div class="field"><label>Type</label><select name="room_type">${['Non-AC', 'AC', 'Deluxe'].map(t => `<option ${r.room_type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`,
    { onSubmit: (d) => r.id ? api(`/owner/rooms/${r.id}`, { method: 'PUT', body: d }) : api(`/owner/properties/${propId}/rooms`, { body: d }) });
}
async function deleteRoom(id) { if (!await confirmBox('Delete this room?', { ok: 'Delete', danger: true })) return; try { await api(`/owner/rooms/${id}`, { method: 'DELETE' }); render(); } catch (e) { toast(e.message, 'error'); } }

// ===================== guests =====================
async function guestForm(propId, roomId, lead = null) {
  store.pendingLead = lead;
  const props = store.props?.length ? store.props : await getProps();
  if (!props.length) return toast('Add a property first');
  const pid = propId || props[0].id;
  const rooms = (await api(`/owner/properties/${pid}/rooms`)).filter(r => r.occupants.length < r.capacity);
  const sel = rooms.find(r => r.id === roomId) || rooms[0];
  modal('Add guest', `
    <div class="field"><label>Property</label><select name="_prop" onchange="guestForm(+this.value, null, store.pendingLead)">${propOptions(props, pid)}</select></div>
    ${rooms.length ? `<div class="field"><label>Room</label><select name="room_id" required onchange="this.form.rent.value=this.selectedOptions[0].dataset.rent">${rooms.map(r => `<option value="${r.id}" data-rent="${r.rent}" ${r === sel ? 'selected' : ''}>Room ${esc(r.room_no)} — ${r.capacity - r.occupants.length} bed(s) free · ${inr(r.rent)}</option>`).join('')}</select></div>
    <div class="two"><div class="field"><label>Guest name</label><input name="name" required autocomplete="off" value="${esc(lead?.name || '')}"></div><div class="field"><label>Mobile</label><input name="phone" inputmode="tel" value="${esc(lead?.phone || '')}"></div></div>
    <div class="field"><label>Email (guest's login)</label><input name="email" type="email" required autocomplete="off" value="${esc(lead?.email || '')}"></div>
    ${lead ? `<input type="hidden" name="lead_id" value="${lead.id}"><p class="muted small">Booking from lead: ${esc(lead.name)}</p>` : ''}
    <div class="two"><div class="field"><label>Monthly rent (₹)</label><input name="rent" type="number" value="${sel.rent}"></div>
      <div class="field"><label>Security deposit (₹)</label><input name="deposit" type="number" value="${sel.rent * 2}"></div></div>
    <div class="two"><div class="field"><label>Move-in date</label><input name="start_date" type="date" value="${lead?.move_in_date || today()}" required></div>
      <div class="field"><label>Agreement length</label><select name="agreement_months">${[[0, 'No fixed term'], [3, '3 months'], [6, '6 months'], [11, '11 months'], [12, '12 months']].map(([v, l]) => `<option value="${v}" ${v === 11 ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
    <div class="field"><label>Food / mess charge per month (₹, 0 if included or not taken)</label><input name="food_charge" type="number" min="0" value="0"></div>
    <div class="two"><div class="field"><label>Booking advance received now (₹)</label><input name="advance" type="number" min="0" value="0"></div>
      <div class="field"><label>Advance paid via</label><select name="advance_method"><option>UPI</option><option>Cash</option><option>Bank transfer</option></select></div></div>
    <p class="muted small">The advance is recorded as paid and deducted from the first month's bill.</p>` : `<p class="error">No vacant beds in this property.</p>`}`,
    { submit: 'Add guest', onSubmit: async (d) => {
      if (!d.room_id) throw new Error('No vacant bed selected');
      const r = await api('/owner/guests', { body: d });
      store.pendingLead = null;
      if (r.tempPassword) setTimeout(() => modal('Guest added', `<p>Share these login details with <b>${esc(d.name)}</b>:</p>
        <div class="creds">Website: <b>${esc(location.origin)}</b><br>Email: <b>${esc(d.email)}</b><br>Password: <b>${esc(r.tempPassword)}</b></div>
        <p class="muted">They should change the password after logging in, then upload ID and sign the agreement.</p>
        ${d.phone ? `<a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/91${esc(d.phone.replace(/\D/g, '').slice(-10))}?text=${encodeURIComponent(`Welcome to ${props.find(p => p.id == pid).name}! Log in to the PG app at ${location.origin}\nEmail: ${d.email}\nPassword: ${r.tempPassword}`)}">Send on WhatsApp</a>` : ''}`), 50);
      else toast('Guest added');
    } });
}

ROUTES.owner['/guests'] = async () => {
  const list = await api('/owner/guests');
  store.guests = list;
  const show = params().get('show') || 'active';
  const rows = list.filter(g => show === 'all' || g.status === show);
  shell(`<div class="topbar"><div><h1>Guests</h1><div class="muted">${list.filter(g => g.status === 'active').length} staying now</div></div><div class="row">
      <select onchange="location.hash='#/guests?show='+this.value" class="auto">${[['active', 'Current guests'], ['ended', 'Moved out'], ['all', 'All']].map(([v, l]) => `<option value="${v}" ${v === show ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn primary" onclick="guestForm()">${icon('plus')} Add guest</button></div></div>
    ${rows.length > 4 ? `<div class="toolbar">${filterBox('Search name, phone, room…', '.main tbody tr')}</div>` : ''}
    <div class="card table-wrap">${rows.length ? `<table><thead><tr><th>Guest</th><th>Room</th><th>Rent</th><th>Dues</th><th>KYC / Agreement</th><th>Status</th><th></th></tr></thead><tbody>
      ${rows.map(g => `<tr><td><b>${esc(g.name)}</b><div class="muted">${esc(g.phone)}<br>${esc(g.email)}</div></td>
        <td>${esc(g.room_no)}<div class="muted">${esc(g.property_name)}</div></td>
        <td>${inr(g.rent)}<div class="muted">Dep. ${inr(g.deposit)}</div></td>
        <td>${g.dues ? `<b class="bad-text">${inr(g.dues)}</b>` : '—'}</td>
        <td><div>${g.docs_verified ? `<span class="badge ok">ID verified</span>` : g.docs_pending ? `<a href="#/documents" class="badge warn">ID to review</a>` : `<span class="badge bad">No ID</span>`}</div>
          <div style="margin-top:.25rem">${g.agreement_accepted_at ? '<span class="badge ok">Signed</span>' : '<span class="badge warn">Unsigned</span>'}${g.agreement_end && g.status === 'active' ? `<div class="muted small">${g.agreement_end < addDays(today(), 30) ? '<b class="bad-text">Ends</b>' : 'Ends'} ${fmtDate(g.agreement_end)}</div>` : ''}</div></td>
        <td>${badge(g.status)}<div class="muted">Since ${fmtDate(g.start_date)}${g.end_date ? `<br>Left ${fmtDate(g.end_date)}` : ''}${g.planned_exit_date && g.status === 'active' ? `<br><b>Leaving ${fmtDate(g.planned_exit_date)}</b>` : ''}</div></td>
        <td><button class="btn sm" onclick="guestActions(${g.tenancy_id})">Manage</button></td></tr>`).join('')}
      </tbody></table>` : empty('No guests here.')}</div>`);
};
function credsModal(title, name, email, pw, phone) {
  modal(title, `<p>Share these with <b>${esc(name)}</b>:</p>
    <div class="creds">Website: <b>${esc(location.origin)}</b><br>Email: <b>${esc(email)}</b><br>Password: <b>${esc(pw)}</b></div>
    <p class="muted small">They can change it later from Account → Change password.</p>
    ${phone ? `<a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/91${esc(String(phone).replace(/\D/g, '').slice(-10))}?text=${encodeURIComponent(`Your Sparoo login:\n${location.origin}\nEmail: ${email}\nPassword: ${pw}`)}">Send on WhatsApp</a>` : ''}`, { noFooter: true });
}
async function resetGuestPassword(tid) {
  const g = store.guests.find(x => x.tenancy_id === tid);
  if (!await confirmBox(`Set a new password for ${g.name}? Their old password stops working and they are logged out.`, { ok: 'Reset password' })) return;
  const r = await api(`/owner/guests/${g.guest_id}/reset-password`, { method: 'POST' });
  credsModal('New password', g.name, r.email, r.tempPassword, g.phone);
}

function guestActions(tid) {
  const g = store.guests.find(x => x.tenancy_id === tid);
  const active = g.status === 'active';
  modal(g.name, `<p class="muted">Room ${esc(g.room_no)} · ${esc(g.property_name)}</p>
    <div class="actions-list">
      <button type="button" class="btn" onclick="viewAgreement(${tid})">${icon('file')} View or print agreement</button>
      <button type="button" class="btn" onclick="resetGuestPassword(${tid})">${icon('refresh')} Reset app password</button>
      ${g.phone ? `<a class="btn" href="tel:${esc(g.phone)}">${icon('phone')} Call</a><a class="btn" target="_blank" rel="noopener" href="https://wa.me/91${esc(g.phone.replace(/\D/g, '').slice(-10))}">${icon('chat')} WhatsApp</a>` : ''}
      ${active ? `<button type="button" class="btn" onclick="chargeForm(${tid})">${icon('plus')} Add a charge</button>
      <button type="button" class="btn" onclick="editStay(${tid})">${icon('edit')} Edit rent, deposit, food</button>
      <button type="button" class="btn" onclick="renewStay(${tid})">${icon('refresh')} Renew agreement</button>
      <button type="button" class="btn" onclick="moveGuest(${tid})">${icon('swap')} Change room</button>
      <button type="button" class="btn danger" onclick="vacate(${tid})">${icon('logout')} Move out and settle deposit</button>` : `
      <div class="card"><b>Settlement</b><br>Deposit ${inr(g.deposit)} − deductions ${inr(g.deposit_deductions)}${g.deduction_note ? ` (${esc(g.deduction_note)})` : ''} − dues adjusted ${inr(g.dues_adjusted)}
        = <b>${g.deposit_refund >= 0 ? 'refund ' + inr(g.deposit_refund) : 'payable by guest ' + inr(-g.deposit_refund)}</b></div>`}
    </div>`, { noFooter: true });
}
function renewStay(tid) {
  const g = store.guests.find(x => x.tenancy_id === tid);
  const base = g.agreement_end && g.agreement_end > today() ? g.agreement_end : today();
  modal(`Renew agreement – ${g.name}`, `<div class="two"><div class="field"><label>New end date</label><input name="agreement_end" type="date" min="${addDays(today(), 1)}" value="${addDays(base, 334)}" required></div>
    <div class="field"><label>Rent from next bill (₹)</label><input name="rent" type="number" value="${g.rent}"></div></div>
    <p class="muted">${esc(g.name)} is notified and asked to sign the updated agreement.</p>`,
    { submit: 'Renew', onSubmit: async (d) => { await api(`/owner/tenancies/${tid}/renew`, { body: d }); toast('Agreement renewed'); } });
}
async function viewAgreement(tid) {
  const t = await api(`/agreement/${tid}`);
  modal('Rental agreement', agreementHtml(t) + `<div class="actions"><button type="button" class="btn primary" id="pa">Print / PDF</button></div>`, { wide: true, noFooter: true });
  loadSignatures($('#modal-root'));
  $('#pa').onclick = () => printAgreement(t);
}
function chargeForm(tid) {
  modal('Add a charge', `<p class="muted">Added to this month's bill if unpaid, otherwise to a separate bill.</p>
    <div class="field"><label>Description</label><input name="description" required placeholder="e.g. Laundry, extra mattress, key replacement"></div>
    <div class="two"><div class="field"><label>Amount (₹)</label><input name="amount" type="number" min="1" required></div>
      <div class="field"><label>For month</label><input name="month" type="month" value="${thisMonth()}"></div></div>`,
    { submit: 'Add charge', onSubmit: async (d) => { await api(`/owner/tenancies/${tid}/charges`, { body: d }); toast('Charge added'); } });
}
function editStay(tid) {
  const g = store.guests.find(x => x.tenancy_id === tid);
  modal('Edit stay', `<div class="two"><div class="field"><label>Monthly rent (₹)</label><input name="rent" type="number" value="${g.rent}"></div>
    <div class="field"><label>Deposit (₹)</label><input name="deposit" type="number" value="${g.deposit}"></div></div>
    <div class="two"><div class="field"><label>Food / mess per month (₹)</label><input name="food_charge" type="number" min="0" value="${g.food_charge || 0}"></div>
    <div class="field"><label>Agreement ends</label><input name="agreement_end" type="date" value="${g.agreement_end || ''}"></div></div>
    <p class="muted">Rent and food changes apply from the next bill.</p>`,
    { onSubmit: (d) => api(`/owner/tenancies/${tid}`, { method: 'PUT', body: d }) });
}
async function moveGuest(tid) {
  const g = store.guests.find(x => x.tenancy_id === tid);
  const rooms = (await api(`/owner/properties/${g.property_id}/rooms`)).filter(r => r.occupants.length < r.capacity);
  if (!rooms.length) return toast('No vacant beds in this property');
  modal('Change room', `<div class="field"><label>New room</label><select name="room_id" onchange="this.form.rent.value=this.selectedOptions[0].dataset.rent">${rooms.map(r => `<option value="${r.id}" data-rent="${r.rent}">Room ${esc(r.room_no)} (${r.capacity - r.occupants.length} free) · ${inr(r.rent)}</option>`).join('')}</select></div>
    <div class="field"><label>New monthly rent (₹)</label><input name="rent" type="number" value="${rooms[0].rent}"></div>`,
    { submit: 'Move', onSubmit: (d) => api(`/owner/tenancies/${tid}/move`, { body: d }) });
}
async function vacate(tid) {
  const g = store.guests.find(x => x.tenancy_id === tid);
  const s = await api(`/owner/tenancies/${tid}/settlement`);
  const form = modal(`Move out ${g.name}`, `
    <div class="field"><label>Move-out date</label><input name="end_date" type="date" value="${s.planned_exit_date || today()}"></div>
    <table class="calc"><tr><td>Security deposit</td><td>${inr(s.deposit)}</td></tr>
      <tr><td>Unpaid bills (${s.unpaid.length})<div class="muted">${s.unpaid.map(i => monthName(i.month) + ' ' + inr(i.amount)).join(', ') || 'none'}</div></td><td id="sd">− ${inr(s.dues)}</td></tr>
      <tr><td><div class="field"><label>Deductions (damage, cleaning…)</label><input name="deductions" type="number" min="0" value="0"></div>
        <input name="deduction_note" placeholder="Reason for deduction"></td><td id="sx">− ₹0</td></tr>
      <tr class="total"><td id="rl">Refund to guest</td><td id="rf"></td></tr></table>
    <label class="check"><input type="checkbox" name="adjust_dues" checked> Adjust unpaid bills from the deposit (marks them paid)</label>
    <div class="two"><div class="field"><label>Refund paid via</label><select name="refund_method"><option>UPI</option><option>Bank transfer</option><option>Cash</option></select></div>
      <div class="field"><label>Refund reference</label><input name="refund_ref"></div></div>`,
    { submit: 'Confirm move out', onSubmit: async (d) => { const r = await api(`/owner/tenancies/${tid}/vacate`, { body: d }); toast(r.refund >= 0 ? `Done. Refund ${inr(r.refund)}` : `Done. Guest still owes ${inr(-r.refund)}`); } });
  const upd = () => {
    const ded = +form.deductions.value || 0, adj = form.adjust_dues.checked ? s.dues : 0, ref = s.deposit - ded - adj;
    $('#sd').textContent = '− ' + inr(adj); $('#sx').textContent = '− ' + inr(ded);
    $('#rl').textContent = ref >= 0 ? 'Refund to guest' : 'Guest still owes'; $('#rf').textContent = inr(Math.abs(ref));
  };
  form.oninput = upd; upd();
}

// ===================== rent & bills =====================
ROUTES.owner['/rent'] = async () => {
  const p = params(), month = p.has('month') ? p.get('month') : thisMonth(), status = p.get('status') || '';
  const list = await api(`/owner/invoices?month=${month}${status ? '&status=' + status : ''}`);
  store.invoices = list;
  const total = list.reduce((s, i) => s + i.amount, 0), paid = list.filter(i => i.status === 'paid').reduce((s, i) => s + i.amount, 0);
  const nav = (m, s) => `location.hash='#/rent?month='+(${m})+'&status='+(${s})`;
  shell(`<div class="topbar"><h1>Rent & bills</h1><div class="row">
      <a class="btn" href="#/electricity">${icon('bolt')} Electricity readings</a>
      <button class="btn primary" onclick="generateInvoices('${month || thisMonth()}')">Generate rent</button></div></div>
    <div class="card row">
      <input type="month" value="${month}" class="auto" onchange="${nav('this.value', `'${status}'`)}">
      <select class="auto" onchange="${nav(`'${month}'`, 'this.value')}">${[['', 'All'], ['due', 'Due'], ['overdue', 'Overdue'], ['pending_verification', 'Verifying'], ['paid', 'Paid']].map(([v, l]) => `<option value="${v}" ${v === status ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${month ? '' : '<span class="badge info">All months</span>'}
      <span class="muted">Collected <b>${inr(paid)}</b> of ${inr(total)}</span>
      ${list.length > 4 ? filterBox('Search guest or room…', '.main tbody tr') : ''}</div>
    <div class="card table-wrap">${list.length ? `<table><thead><tr><th>Guest</th><th>Bill</th><th>Amount</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map(i => `<tr><td><b>${esc(i.guest_name)}</b><div class="muted">Room ${esc(i.room_no)} · ${esc(i.property_name)}</div></td>
        <td>${monthName(i.month)}${i.is_rent ? '' : ' <span class="badge info">Extra</span>'}
          <div class="items">${i.items.map(it => `<div><span>${esc(it.description)}</span><span>${inr(it.amount)}${it.kind !== 'rent' && i.status !== 'paid' && it.amount ? ` <button class="x" title="Remove / waive" onclick="removeItem(${it.id})" aria-label="Remove">${icon('x')}</button>` : ''}</span></div>`).join('')}</div></td>
        <td><b>${inr(i.amount)}</b></td>
        <td>${fmtDate(i.due_date)}${i.status !== 'paid' && i.due_date < today() ? '<br><span class="badge bad">Overdue</span>' : ''}</td>
        <td>${badge(i.status)}${i.payment_ref ? `<div class="muted">${esc(i.method)} · ${esc(i.payment_ref)}</div>` : i.method ? `<div class="muted">${esc(i.method)}</div>` : ''}${i.paid_at ? `<div class="muted">${fmtDate(i.paid_at)}</div>` : ''}</td>
        <td><div class="row">${i.status === 'pending_verification' ? `<button class="btn sm primary" onclick="verifyPay(${i.id})">Confirm</button><button class="btn sm danger" onclick="rejectPay(${i.id})">Reject</button>` : ''}
          ${i.status === 'due' ? `<button class="btn sm" onclick="markPaid(${i.id})">Record payment</button>
            ${i.phone ? `<a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/91${esc(i.phone.replace(/\D/g, '').slice(-10))}?text=${encodeURIComponent(`Hi ${i.guest_name}, a gentle reminder that your bill of ${inr(i.amount)} for ${monthName(i.month)} is due on ${fmtDate(i.due_date)}. You can pay from the Sparoo app. Thank you!`)}">${icon('chat')} Remind</a>` : ''}` : ''}</div></td></tr>`).join('')}
      </tbody></table>` : empty(`No bills${month ? ' for ' + monthName(month) : ''}. ${month ? 'Click "Generate rent" to create them for all current guests (or turn on auto-billing in property settings).' : ''}`)}</div>`);
};
function generateInvoices(month) {
  modal('Generate monthly rent', `<p>Creates a rent bill for every current guest who doesn't have one yet for this month. Guests are notified.</p>
    <div class="field"><label>Month</label><input name="month" type="month" value="${month}"></div>`,
    { submit: 'Generate', onSubmit: async (d) => { const r = await api('/owner/invoices/generate', { body: d }); toast(`${r.created} bill(s) created`); } });
}
function markPaid(id) {
  modal('Record payment', `<div class="field"><label>Method</label><select name="method"><option>Cash</option><option>UPI</option><option>Bank transfer</option><option>Cheque</option></select></div>
    <div class="field"><label>Reference (optional)</label><input name="payment_ref"></div>`,
    { submit: 'Mark as paid', onSubmit: (d) => api(`/owner/invoices/${id}/mark-paid`, { body: d }) });
}
async function removeItem(id) { if (!await confirmBox('Remove this charge from the bill? (A removed late fee will not be re-added.)', { ok: 'Remove', danger: true })) return; await api(`/owner/invoice-items/${id}`, { method: 'DELETE' }); render(); }

ROUTES.owner['/electricity'] = async () => {
  const props = await getProps();
  if (!props.length) return shell(`<div class="card">${empty('Add a property first.')}</div>`);
  const p = params(), pid = +p.get('p') || props[0].id, month = p.get('month') || thisMonth();
  const d = await api(`/owner/properties/${pid}/electricity?month=${month}`);
  shell(`<div class="topbar"><div><a href="#/rent">← Rent & bills</a><h1>Electricity readings</h1></div></div>
    <div class="card row"><select class="auto" onchange="location.hash='#/electricity?p='+this.value+'&month=${month}'">${propOptions(props, pid)}</select>
      <input type="month" class="auto" value="${month}" onchange="location.hash='#/electricity?p=${pid}&month='+this.value"></div>
    <form class="card" id="elec"><p class="muted">Enter each room's meter reading. Units × rate is split equally among the room's current guests and added to their ${monthName(month)} bill.</p>
      <div class="field" style="max-width:200px"><label>Rate (₹ per unit)</label><input name="rate" type="number" step="0.1" min="0" value="${d.rate || ''}" required></div>
      <div class="table-wrap"><table><thead><tr><th>Room</th><th>Guests</th><th>Previous</th><th>Current</th><th>Bill</th></tr></thead><tbody>
      ${d.rooms.map(r => `<tr data-room="${r.id}" data-occ="${r.occupants}"><td>${esc(r.room_no)}</td><td>${r.occupants}</td>
        ${r.curr_reading != null ? `<td>${r.prev_reading}</td><td>${r.curr_reading}</td><td>${inr(r.amount)} <span class="badge ok">Billed</span></td>`
          : `<td><input class="num" name="prev" type="number" step="0.1" value="${r.last_reading ?? ''}" placeholder="0"></td><td><input class="num" name="curr" type="number" step="0.1"></td><td class="calc-cell muted">—</td>`}</tr>`).join('')}
      </tbody></table></div><div class="error" hidden></div><button class="btn primary">Add to bills</button></form>`);
  const f = $('#elec');
  f.oninput = () => $$('tr[data-room]', f).forEach(tr => {
    const c = $('.calc-cell', tr); if (!c) return;
    const units = (+$('[name=curr]', tr).value || 0) - (+$('[name=prev]', tr).value || 0), amt = Math.round(units * (+f.rate.value || 0)), occ = +tr.dataset.occ;
    c.textContent = $('[name=curr]', tr).value === '' ? '—' : units < 0 ? 'Check reading' : `${units} units = ${inr(amt)}${occ > 1 ? ` (${inr(Math.round(amt / occ))} each)` : ''}`;
  });
  f.onsubmit = async (e) => {
    e.preventDefault();
    const readings = $$('tr[data-room]', f).filter(tr => $('[name=curr]', tr)?.value).map(tr => ({ room_id: +tr.dataset.room, prev_reading: $('[name=prev]', tr).value, curr_reading: $('[name=curr]', tr).value }));
    if (!readings.length) return toast('Enter at least one current reading');
    try { const r = await api(`/owner/properties/${pid}/electricity`, { body: { month, rate: f.rate.value, readings } }); toast(`${r.results.filter(x => !x.skipped).length} room(s) billed`); render(); }
    catch (ex) { const er = $('.error', f); er.hidden = false; er.textContent = ex.message; }
  };
};

// ===================== complaints =====================
ROUTES.owner['/complaints'] = async () => {
  const list = await api('/owner/complaints');
  store.complaints = list;
  shell(`<div class="topbar"><h1>Complaints & requests</h1></div>
    ${list.length ? list.map(c => `<div class="card"><div class="row between">
        <div>${badge(c.status)} <b>${esc(c.category)}</b> · ${esc(c.guest_name)} · Room ${esc(c.room_no)} · ${esc(c.property_name)}</div>
        <span class="muted">${fmtDate(c.created_at)}</span></div>
      <p>${esc(c.description)}</p>${c.owner_note ? `<p class="reply">Your reply: ${esc(c.owner_note)}</p>` : ''}
      ${c.rating ? `<p class="small">Guest rating: ${'★'.repeat(c.rating)}${'☆'.repeat(5 - c.rating)}${c.rating_comment ? ' — ' + esc(c.rating_comment) : ''}</p>` : ''}
      <div class="row"><button class="btn sm" onclick="updateComplaint(${c.id})">Update</button>
        ${c.status !== 'resolved' && can('tasks') ? `<button class="btn sm" onclick="taskForm(null, ${c.id})">→ Assign as task</button>` : ''}</div></div>`).join('')
      : `<div class="card">${empty('No complaints yet.')}</div>`}`);
};
function updateComplaint(id) {
  const c = store.complaints.find(x => x.id === id);
  modal('Update complaint', `<p class="muted">${esc(c.description)}</p>
    <div class="field"><label>Status</label><select name="status">${[['open', 'Open'], ['in_progress', 'In progress'], ['resolved', 'Resolved']].map(([v, l]) => `<option value="${v}" ${v === c.status ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label>Reply to guest</label><textarea name="owner_note">${esc(c.owner_note)}</textarea></div>`,
    { onSubmit: (d) => api(`/owner/complaints/${id}`, { method: 'PUT', body: d }) });
}

// ===================== documents =====================
ROUTES.owner['/documents'] = async () => {
  const list = await api('/owner/documents');
  shell(`<div class="topbar"><h1>Guest documents (KYC)</h1></div>
    <div class="card table-wrap">${list.length ? `<table><thead><tr><th>Guest</th><th>Document</th><th>Uploaded</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map(d => `<tr><td><b>${esc(d.guest_name)}</b><div class="muted">Room ${esc(d.room_no)} · ${esc(d.property_name)}</div></td>
        <td>${esc(d.doc_type)}<div class="muted">${esc(d.original_name)} · ${Math.ceil(d.size / 1024)} KB</div></td><td>${fmtDate(d.uploaded_at)}</td>
        <td>${badge(d.status)}${d.note ? `<div class="muted">${esc(d.note)}</div>` : ''}</td>
        <td><div class="row"><button class="btn sm" onclick="openFile('/documents/${d.id}/file')">View</button>
          ${d.status !== 'verified' ? `<button class="btn sm primary" onclick="reviewDoc(${d.id},'verified')">Verify</button>` : ''}
          ${d.status !== 'rejected' ? `<button class="btn sm danger" onclick="reviewDoc(${d.id},'rejected')">Reject</button>` : ''}</div></td></tr>`).join('')}
      </tbody></table>` : empty('No documents uploaded yet. Guests upload ID proof from their app.')}</div>`);
};
async function reviewDoc(id, status) {
  let note = '';
  if (status === 'rejected') { note = await promptBox('Reject document', 'Reason (sent to the guest)', 'Image is not clear, please upload again', { ok: 'Reject' }); if (note === null) return; }
  await api(`/owner/documents/${id}`, { method: 'PUT', body: { status, note } }); toast('Updated'); render();
}

// ===================== visitors =====================
ROUTES.owner['/visitors'] = async () => {
  const [list, guests, props] = await Promise.all([api('/owner/visitors'), api('/owner/guests'), getProps()]);
  store.activeGuests = guests.filter(g => g.status === 'active');
  shell(`<div class="topbar"><h1>Visitor log</h1><button class="btn primary" onclick="walkIn()">${icon('plus')} Log walk-in visitor</button></div>
    <div class="card table-wrap">${list.length ? `<table><thead><tr><th>Visitor</th><th>Visiting</th><th>Date / time</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map(v => `<tr><td><b>${esc(v.visitor_name)}</b><div class="muted">${esc(v.phone)}${v.purpose ? ' · ' + esc(v.purpose) : ''}</div></td>
        <td>${v.guest_name ? `${esc(v.guest_name)}<div class="muted">Room ${esc(v.room_no || '—')}</div>` : '<span class="muted">—</span>'}</td>
        <td>${v.in_time ? `In ${fmtTime(v.in_time)}` : `Expected ${fmtDate(v.expected_on)}`}${v.out_time ? `<br>Out ${fmtTime(v.out_time)}` : ''}</td>
        <td>${badge(v.status)}</td>
        <td>${v.status === 'expected' ? `<button class="btn sm primary" onclick="visitorAct(${v.id},'checkin')">Check in</button>` : v.status === 'in' ? `<button class="btn sm" onclick="visitorAct(${v.id},'checkout')">Check out</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : empty('No visitors logged. Guests can pre-register visitors from their app.')}</div>`);
  store.props = props;
};
function walkIn() {
  modal('Log walk-in visitor', `<div class="field"><label>Property</label><select name="property_id">${propOptions(store.props)}</select></div>
    <div class="two"><div class="field"><label>Visitor name</label><input name="visitor_name" required></div><div class="field"><label>Mobile</label><input name="phone" inputmode="tel"></div></div>
    <div class="field"><label>Visiting guest</label><select name="guest_id"><option value="">— None / delivery / staff —</option>${store.activeGuests.map(g => `<option value="${g.guest_id}">${esc(g.name)} (Room ${esc(g.room_no)})</option>`).join('')}</select></div>
    <div class="field"><label>Purpose</label><input name="purpose" placeholder="e.g. Family visit, delivery, repair"></div>`,
    { submit: 'Check in', onSubmit: (d) => api('/owner/visitors', { body: d }) });
}
async function visitorAct(id, a) { await api(`/owner/visitors/${id}/${a}`, { body: {} }); render(); }

// ===================== food =====================
ROUTES.owner['/food'] = async () => {
  const props = await getProps();
  if (!props.length) return shell(`<div class="card">${empty('Add a property first.')}</div>`);
  const pid = +params().get('p') || props[0].id, date = params().get('date') || addDays(today(), 1);
  const [menu, meals] = await Promise.all([api(`/owner/properties/${pid}/menu`), api(`/owner/properties/${pid}/meals?date=${date}`)]);
  const cell = (day, meal) => menu.find(m => m.day === day && m.meal === meal)?.items || '';
  const order = [1, 2, 3, 4, 5, 6, 0];
  shell(`<div class="topbar"><h1>Food</h1><select class="auto" onchange="location.hash='#/food?p='+this.value">${propOptions(props, pid)}</select></div>
    <div class="card"><div class="row between"><h2>Meal headcount</h2><input type="date" class="auto" value="${date}" onchange="location.hash='#/food?p=${pid}&date='+this.value"></div>
      <div class="meals">${meals.meals.map(m => `<div><div class="value">${m.eating}<span class="muted small"> / ${meals.total}</span></div><div class="muted">${cap(m.meal)}</div>
        ${m.skipping.length ? `<div class="small muted">Skipping: ${m.skipping.map(esc).join(', ')}</div>` : ''}</div>`).join('')}</div>
      <p class="muted small">Guests mark meals they'll skip in their app (from the next day onward). Plan cooking with these numbers to cut waste.</p></div>
    <form class="card" id="menuf"><div class="row between"><h2>Weekly menu</h2><button class="btn primary">Save menu</button></div>
      <div class="table-wrap"><table class="menu"><thead><tr><th>Day</th>${MEALS.map(m => `<th>${cap(m)}</th>`).join('')}</tr></thead><tbody>
      ${order.map(d => `<tr><td><b>${DAYS[d].slice(0, 3)}</b></td>${MEALS.map(m => `<td><input data-day="${d}" data-meal="${m}" value="${esc(cell(d, m))}"></td>`).join('')}</tr>`).join('')}
      </tbody></table></div></form>`);
  $('#menuf').onsubmit = async (e) => {
    e.preventDefault();
    await api(`/owner/properties/${pid}/menu`, { method: 'PUT', body: { items: $$('#menuf input').map(i => ({ day: +i.dataset.day, meal: i.dataset.meal, items: i.value })) } });
    toast('Menu saved');
  };
};

// ===================== staff =====================
ROUTES.owner['/staff'] = async () => {
  const [list, props] = await Promise.all([api('/owner/staff'), getProps()]);
  store.staff = list;
  const total = list.filter(s => s.active).reduce((a, s) => a + s.salary, 0);
  shell(`<div class="topbar"><div><h1>Staff</h1><div class="muted">Monthly payroll ${inr(total)}</div></div><button class="btn primary" onclick="staffForm()">${icon('plus')} Add staff</button></div>
    <div class="card table-wrap">${list.length ? `<table><thead><tr><th>Name</th><th>Role</th><th>Property</th><th>Salary</th><th>${monthName(thisMonth())}</th>${isOwner() ? '<th>App login</th>' : ''}<th></th></tr></thead><tbody>
      ${list.map(s => `<tr class="${s.active ? '' : 'dim'}"><td><b>${esc(s.name)}</b><div class="muted">${s.phone ? `<a href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}</div></td><td>${esc(s.role)}${s.active ? '' : ' <span class="badge info">Inactive</span>'}</td>
        <td>${esc(s.property_name || 'All')}</td><td>${inr(s.salary)}</td>
        <td>${s.paid_this_month ? `<span class="badge ok">Paid ${inr(s.paid_this_month)}</span>` : s.active ? '<span class="badge warn">Unpaid</span>' : '—'}</td>
        ${isOwner() ? `<td>${s.active ? `<button class="btn sm" onclick="teamForm(${s.id})">${s.user_id ? 'Manage login' : 'Give app login'}</button>` : '—'}</td>` : ''}
        <td><div class="row">${s.active && !s.paid_this_month ? `<button class="btn sm primary" onclick="paySalary(${s.id})">Pay salary</button>` : ''}<button class="btn sm" onclick="staffForm(${s.id})">Edit</button></div></td></tr>`).join('')}
      </tbody></table>` : empty('Add your cook, cleaner, warden or security guard to track salaries.')}</div>`);
};
function staffForm(id) {
  const s = store.staff.find(x => x.id === id) || { active: 1 };
  modal(s.id ? 'Edit staff' : 'Add staff', `
    <div class="two"><div class="field"><label>Name</label><input name="name" required value="${esc(s.name)}"></div>
      <div class="field"><label>Role</label><input name="role" required value="${esc(s.role)}" list="roles"><datalist id="roles">${['Cook', 'Cleaner', 'Warden', 'Security guard', 'Manager', 'Electrician', 'Helper'].map(r => `<option>${r}</option>`).join('')}</datalist></div></div>
    <div class="two"><div class="field"><label>Mobile</label><input name="phone" value="${esc(s.phone)}"></div>
      <div class="field"><label>Monthly salary (₹)</label><input name="salary" type="number" min="0" value="${s.salary || ''}"></div></div>
    <div class="field"><label>Property</label><select name="property_id">${propOptions(store.props, s.property_id, 'All properties')}</select></div>
    ${s.id ? `<label class="check"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Currently employed</label>` : ''}`,
    { onSubmit: (d) => s.id ? api(`/owner/staff/${s.id}`, { method: 'PUT', body: d }) : api('/owner/staff', { body: d }) });
}
function paySalary(id) {
  const s = store.staff.find(x => x.id === id);
  modal(`Pay ${s.name}`, `<div class="two"><div class="field"><label>For month</label><input name="month" type="month" value="${thisMonth()}"></div>
    <div class="field"><label>Amount (₹)</label><input name="amount" type="number" value="${s.salary}"></div></div><p class="muted">Recorded as a Salary expense.</p>`,
    { submit: 'Record payment', onSubmit: (d) => api(`/owner/staff/${id}/pay`, { body: d }) });
}

// ===================== expenses =====================
ROUTES.owner['/expenses'] = async () => {
  const month = params().has('month') ? params().get('month') : thisMonth();
  const [list] = await Promise.all([api(`/owner/expenses${month ? '?month=' + month : ''}`), getProps()]);
  const total = list.reduce((a, e) => a + e.amount, 0);
  const byCat = Object.entries(list.reduce((m, e) => (m[e.category] = (m[e.category] || 0) + e.amount, m), {})).sort((a, b) => b[1] - a[1]);
  shell(`<div class="topbar"><h1>Expenses</h1><button class="btn primary" onclick="expenseForm()">${icon('plus')} Add expense</button></div>
    <div class="card row"><input type="month" class="auto" value="${month}" onchange="location.hash='#/expenses?month='+this.value"><span>Total <b>${inr(total)}</b></span></div>
    ${byCat.length ? `<div class="card"><h2>By category</h2>${byCat.map(([c, a]) => `<div class="hbar"><span>${esc(c)}</span><div class="track"><div class="fill" style="width:${Math.max(2, a / byCat[0][1] * 100)}%"></div></div><b>${inr(a)}</b></div>`).join('')}</div>` : ''}
    <div class="card table-wrap">${list.length ? `<table><thead><tr><th>Date</th><th>Category</th><th>Note</th><th>Property</th><th>Amount</th><th></th></tr></thead><tbody>
      ${list.map(e => `<tr><td>${fmtDate(e.date)}</td><td>${esc(e.category)}</td><td>${esc(e.note)}</td><td>${esc(e.property_name || 'All')}</td><td><b>${inr(e.amount)}</b></td>
        <td><button class="btn sm danger" onclick="deleteExpense(${e.id})">Delete</button></td></tr>`).join('')}
      </tbody></table>` : empty('No expenses recorded for this month.')}</div>`);
};
function expenseForm() {
  modal('Add expense', `<div class="two"><div class="field"><label>Category</label><select name="category">${EXPENSE_CATS.map(c => `<option>${c}</option>`).join('')}</select></div>
    <div class="field"><label>Amount (₹)</label><input name="amount" type="number" min="1" required></div></div>
    <div class="two"><div class="field"><label>Date</label><input name="date" type="date" value="${today()}"></div>
      <div class="field"><label>Property</label><select name="property_id">${propOptions(store.props, null, 'All / general')}</select></div></div>
    <div class="field"><label>Note</label><input name="note" placeholder="e.g. Vegetables from market"></div>`,
    { onSubmit: (d) => api('/owner/expenses', { body: d }) });
}
async function deleteExpense(id) { if (await confirmBox('Delete this expense?', { ok: 'Delete', danger: true })) { await api(`/owner/expenses/${id}`, { method: 'DELETE' }); render(); } }

// ===================== reports =====================
ROUTES.owner['/reports'] = async () => {
  const p = params(), months = p.get('m') || '6', pid = p.get('p') || '';
  const [r, props] = await Promise.all([api(`/owner/reports?months=${months}${pid ? '&property_id=' + pid : ''}`), getProps()]);
  const sum = (k) => r.series.reduce((a, x) => a + x[k], 0);
  const rows = r.series.map(s => ({ label: monthShort(s.month), ...s }));
  const kindLabel = { rent: 'Rent', electricity: 'Electricity', late_fee: 'Late fees', food: 'Food / mess', advance: 'Booking advances', other: 'Other charges' };
  const nav = (k, v) => `location.hash='#/reports?m='+(${k === 'm' ? v : `'${months}'`})+'&p='+(${k === 'p' ? v : `'${pid}'`})`;
  shell(`<div class="topbar"><h1>Reports</h1><div class="row">
      <select class="auto" onchange="${nav('p', 'this.value')}">${propOptions(props, pid, 'All properties')}</select>
      <select class="auto" onchange="${nav('m', 'this.value')}">${[3, 6, 12].map(n => `<option value="${n}" ${n == months ? 'selected' : ''}>Last ${n} months</option>`).join('')}</select>
      <button class="btn" onclick="exportReport()">${icon('download')} CSV</button></div></div>
    <div class="kpis">
      <div class="kpi hero"><span class="kpi-ic">${icon('wallet')}</span><div class="kpi-l">Income received</div><div class="kpi-v">${inr(sum('income'))}</div></div>
      <div class="kpi"><span class="kpi-ic k-bad">${icon('receipt')}</span><div class="kpi-l">Expenses</div><div class="kpi-v">${inr(sum('expenses'))}</div></div>
      <div class="kpi"><span class="kpi-ic k-ok">${icon('chart')}</span><div class="kpi-l">Net profit</div><div class="kpi-v ${sum('profit') < 0 ? 'bad-text' : ''}">${inr(sum('profit'))}</div>
        <div class="kpi-s">${sum('income') ? Math.round(sum('profit') / sum('income') * 100) + '% margin' : ''}</div></div>
      <div class="kpi"><span class="kpi-ic k-acc">${icon('checkcircle')}</span><div class="kpi-l">Collection rate</div><div class="kpi-v">${sum('billed') ? Math.round(sum('income') / sum('billed') * 100) : 0}%</div><div class="kpi-s">received ÷ billed</div></div>
    </div>
    <div class="card"><h2>Income vs expenses</h2>${barChart(rows, [{ key: 'income', label: 'Income', cls: 's1' }, { key: 'expenses', label: 'Expenses', cls: 's2' }])}
      <div class="table-wrap"><table class="compact"><thead><tr><th>Month</th><th>Billed</th><th>Received</th><th>Expenses</th><th>Profit</th></tr></thead><tbody>
      ${r.series.map(s => `<tr><td>${monthName(s.month)}</td><td>${inr(s.billed)}</td><td>${inr(s.income)}</td><td>${inr(s.expenses)}</td><td class="${s.profit < 0 ? 'bad-text' : ''}"><b>${inr(s.profit)}</b></td></tr>`).join('')}
      </tbody></table></div></div>
    <div class="grid wide">
      <div class="card"><h2>Expenses by category</h2>${r.byCategory.length ? r.byCategory.map(c => `<div class="hbar"><span>${esc(c.category)}</span><div class="track"><div class="fill" style="width:${Math.max(2, c.amount / r.byCategory[0].amount * 100)}%"></div></div><b>${inr(c.amount)}</b></div>`).join('') : '<div class="muted">No expenses</div>'}</div>
      <div class="card"><h2>Income by type</h2>${r.incomeByKind.length ? r.incomeByKind.map(c => `<div class="hbar"><span>${kindLabel[c.kind]}</span><div class="track"><div class="fill" style="width:${Math.max(2, c.amount / r.incomeByKind[0].amount * 100)}%"></div></div><b>${inr(c.amount)}</b></div>`).join('') : '<div class="muted">No income yet</div>'}</div>
      <div class="card"><h2>Outstanding dues</h2>
        <div class="li"><span>Not yet due</span><b>${inr(r.aging.not_due)}</b></div>
        <div class="li"><span>Overdue up to 30 days</span><b>${inr(r.aging.d0_30)}</b></div>
        <div class="li"><span>Overdue over 30 days</span><b class="bad-text">${inr(r.aging.d30plus)}</b></div>
        ${r.defaulters.length ? `<h3 style="margin-top:1rem">Top defaulters</h3>${r.defaulters.map(d => `<div class="li"><span>${esc(d.name)} · Room ${esc(d.room_no)}<div class="muted small">since ${fmtDate(d.oldest)}</div></span><b class="bad-text">${inr(d.amount)}</b></div>`).join('')}` : ''}</div>
      <div class="card" id="fbcard"><h2>Guest feedback</h2><div class="muted">Loading…</div></div>
      <div class="card"><h2>Export for your accountant</h2><p class="muted small">Spreadsheet files (open in Excel / Google Sheets, import into Tally or Zoho Books).</p>
        <div class="two"><div class="field"><label>From</label><input type="date" id="exFrom" value="${addDays(today(), -30)}"></div><div class="field"><label>To</label><input type="date" id="exTo" value="${today()}"></div></div>
        <div class="row"><button class="btn" onclick="exportFile('invoices')">${icon('download')} Bills</button><button class="btn" onclick="exportFile('payments')">${icon('download')} Payments received</button>${can('expenses') ? `<button class="btn" onclick="exportFile('expenses')">${icon('download')} Expenses</button>` : ''}</div></div>
    </div>`);
  store.report = r;
  wireCharts();
  loadFeedbackCard();
};
function exportReport() {
  const lines = [['Month', 'Billed', 'Received', 'Expenses', 'Profit'], ...store.report.series.map(s => [s.month, s.billed, s.income, s.expenses, s.profit])];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.map(l => l.join(',')).join('\n')], { type: 'text/csv' }));
  a.download = `pg-report-${today()}.csv`; a.click();
}

// ===================== notices =====================
ROUTES.owner['/notices'] = async () => {
  const [list] = await Promise.all([api('/owner/notices'), getProps()]);
  shell(`<div class="topbar"><h1>Notices</h1><button class="btn primary" onclick="noticeForm()">${icon('plus')} Post notice</button></div>
    <div class="card">${list.length ? list.map(n => `<div class="notice"><div class="row between"><b>${esc(n.title)}</b>
        <button class="btn sm danger" onclick="deleteNotice(${n.id})">Delete</button></div>
      <div class="pre">${esc(n.body)}</div><div class="muted">${esc(n.property_name)} · ${fmtDate(n.created_at)}</div></div>`).join('')
      : empty('Post announcements like maintenance schedules or rule changes — every guest in that property is notified.')}</div>`);
};
function noticeForm() {
  if (!store.props.length) return toast('Add a property first');
  modal('Post notice', `<div class="field"><label>Property</label><select name="property_id">${propOptions(store.props)}</select></div>
    <div class="field"><label>Title</label><input name="title" required></div><div class="field"><label>Message</label><textarea name="body" required></textarea></div>`,
    { submit: 'Post & notify guests', onSubmit: (d) => api('/owner/notices', { body: d }) });
}
async function deleteNotice(id) { if (await confirmBox('Delete this notice?', { ok: 'Delete', danger: true })) { await api(`/owner/notices/${id}`, { method: 'DELETE' }); render(); } }
