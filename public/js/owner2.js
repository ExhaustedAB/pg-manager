// Owner screens added in v3: leads & bookings, tasks, gate & attendance, photos, team access, branding, feedback, exports.
const readFile = (file) => new Promise((ok, err) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = err; r.readAsDataURL(file); });
const stars = (n) => (n ? `<span class="stars" title="${n} of 5">${'★'.repeat(Math.round(n))}${'☆'.repeat(5 - Math.round(n))}</span> ${n}` : '—');

// ===================== leads & bookings =====================
const LEAD_STAGES = [['new', 'New', 'bad'], ['contacted', 'Contacted', 'warn'], ['visit', 'Visit planned', 'info'], ['booked', 'Booked', 'ok'], ['lost', 'Lost', 'info']];
const leadBadge = (st) => { const [, l, c] = LEAD_STAGES.find(x => x[0] === st) || [st, st, 'info']; return `<span class="badge ${c}">${l}</span>`; };
ROUTES.owner['/leads'] = async () => {
  const [{ items, sources }, props] = await Promise.all([api('/owner/leads'), getProps()]);
  store.leads = items; store.leadSources = sources;
  const show = params().get('show') || 'open';
  const rows = items.filter(l => show === 'all' || (show === 'open' ? !['booked', 'lost'].includes(l.status) : l.status === show));
  const count = (st) => items.filter(l => l.status === st).length;
  const listed = props.filter(p => p.listed && p.slug);
  shell(`<div class="topbar"><h1>Leads & bookings</h1><button class="btn primary" onclick="leadForm()">${icon('plus')} Add enquiry</button></div>
    <div class="grid">${LEAD_STAGES.map(([st, l]) => `<a class="card stat link" href="#/leads?show=${st}"><div class="label">${l}</div><div class="value">${count(st)}</div></a>`).join('')}</div>
    ${listed.length ? `<div class="card small note-line">${icon('globe')} Enquiries from your public page${listed.length > 1 ? 's' : ''} arrive here automatically: ${listed.map(p => `<a target="_blank" rel="noopener" href="/#/listing/${esc(p.slug)}">${esc(p.name)}</a>
      <button class="btn sm" onclick="shareListing(${p.id})">Share</button>`).join(' · ')}</div>`
      : `<div class="card small note-line">${icon('info')} Turn on a <b>public listing page</b> in a property's Settings — people can see rooms, rent and photos and send enquiries straight here.</div>`}
    <div class="card row">${rows.length > 4 ? filterBox('Search leads…', '.main tbody tr') : ''}<select class="auto" onchange="location.hash='#/leads?show='+this.value">${[['open', 'Open leads'], ...LEAD_STAGES.map(([v, l]) => [v, l]), ['all', 'All']].map(([v, l]) => `<option value="${v}" ${v === show ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="card table-wrap">${rows.length ? `<table><thead><tr><th>Name</th><th>Looking for</th><th>Source</th><th>Stage</th><th></th></tr></thead><tbody>
      ${rows.map(l => `<tr><td><b>${esc(l.name)}</b><div class="muted small">${esc(l.phone)}${l.email ? '<br>' + esc(l.email) : ''}</div></td>
        <td>${esc(l.property_name || 'Any property')}<div class="muted small">${[l.room_pref, l.budget ? 'Budget ' + inr(l.budget) : '', l.move_in_date ? 'From ' + fmtDate(l.move_in_date) : ''].filter(Boolean).map(esc).join(' · ')}</div>
          ${l.notes ? `<div class="small">${esc(l.notes)}</div>` : ''}</td>
        <td>${esc(l.source)}<div class="muted small">${fmtDate(l.created_at)}</div></td>
        <td>${leadBadge(l.status)}${l.visit_on && l.status === 'visit' ? `<div class="muted small">Visit ${fmtDate(l.visit_on)}</div>` : ''}</td>
        <td><div class="row">${l.phone ? `<a class="btn sm" href="tel:${esc(l.phone)}" aria-label="Call">${icon('phone')}</a><a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/91${esc(l.phone.replace(/\D/g, '').slice(-10))}" aria-label="WhatsApp">${icon('chat')}</a>` : ''}
          <button class="btn sm" onclick="leadForm(${l.id})">Update</button>
          ${!['booked', 'lost'].includes(l.status) && can('guests') ? `<button class="btn sm primary" onclick="bookLead(${l.id})">Book bed</button>` : ''}</div></td></tr>`).join('')}
      </tbody></table>` : empty('No leads here. Add walk-ins and phone enquiries, or share your public page.')}</div>`);
};
function leadForm(id) {
  const l = store.leads.find(x => x.id === id) || { status: 'new', source: 'walk-in' };
  modal(l.id ? `Lead: ${l.name}` : 'Add enquiry', `
    <div class="two"><div class="field"><label>Name</label><input name="name" required value="${esc(l.name)}"></div><div class="field"><label>Mobile</label><input name="phone" inputmode="tel" value="${esc(l.phone)}"></div></div>
    <div class="two"><div class="field"><label>Email</label><input name="email" type="email" value="${esc(l.email)}"></div>
      <div class="field"><label>Source</label><select name="source">${store.leadSources.map(x => `<option ${x === l.source ? 'selected' : ''}>${x}</option>`).join('')}</select></div></div>
    <div class="field"><label>Property</label><select name="property_id">${propOptions(store.props, l.property_id, 'Any')}</select></div>
    <div class="two"><div class="field"><label>Room preference</label><input name="room_pref" value="${esc(l.room_pref)}" placeholder="e.g. 2-sharing AC"></div>
      <div class="field"><label>Budget (₹/month)</label><input name="budget" type="number" value="${l.budget || ''}"></div></div>
    <div class="two"><div class="field"><label>Wants to move in</label><input name="move_in_date" type="date" value="${l.move_in_date || ''}"></div>
      ${l.id ? `<div class="field"><label>Stage</label><select name="status">${LEAD_STAGES.map(([v, t]) => `<option value="${v}" ${v === l.status ? 'selected' : ''}>${t}</option>`).join('')}</select></div>` : '<div></div>'}</div>
    ${l.id ? `<div class="field"><label>Visit date (if planned)</label><input name="visit_on" type="date" value="${l.visit_on || ''}"></div>` : ''}
    <div class="field"><label>Notes</label><textarea name="notes" rows="2">${esc(l.notes)}</textarea></div>
    ${l.id ? `<button type="button" class="btn sm danger" onclick="deleteLead(${l.id})">Delete lead</button>` : ''}`,
    { onSubmit: (d) => (l.id ? api(`/owner/leads/${l.id}`, { method: 'PUT', body: d }) : api('/owner/leads', { body: d })) });
}
async function deleteLead(id) { if (await confirmBox('Delete this lead?', { ok: 'Delete', danger: true })) { await api(`/owner/leads/${id}`, { method: 'DELETE' }); closeModal(); render(); } }
function bookLead(id) { const l = store.leads.find(x => x.id === id); guestForm(l.property_id, null, l); }
function shareListing(pid) {
  const { slug, name } = store.props.find(p => p.id === pid);
  const url = `${location.origin}/#/listing/${slug}`;
  modal('Share your listing', `<div class="creds">${esc(url)}</div>
    <div class="row"><button type="button" class="btn" onclick="navigator.clipboard.writeText($('.creds').textContent).then(() => toast('Link copied'))">${icon('copy')} Copy link</button>
    <a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`${name} — see rooms, rent and photos, and book a visit: ${url}`)}">${icon('chat')} Share on WhatsApp</a></div>
    <p class="muted small">Post it on your Google Business profile, Instagram bio, OLX / NoBroker ads and WhatsApp groups.</p>`, { noFooter: true });
}

// ===================== listing photos =====================
async function photosManager(pid) {
  const photos = await api(`/owner/properties/${pid}/photos`);
  const p = store.props.find(x => x.id === pid);
  const form = modal(`Photos – ${p.name}`, `<p class="muted small">Shown on your public listing page. Up to 12 photos, 3 MB each.</p>
    <div class="photo-grid">${photos.map(ph => `<div><img src="/api/public/photos/${ph.id}" alt="" onerror="this.alt='Visible once the listing is public'"><button type="button" class="btn sm danger" onclick="deletePhoto(${ph.id}, ${pid})">Remove</button></div>`).join('') || '<div class="muted">No photos yet.</div>'}</div>
    <div class="field" style="margin-top:1rem"><label>Add photos</label><input type="file" name="files" accept="image/jpeg,image/png,image/webp" multiple></div>
    ${p.listed ? '' : '<p class="muted small">Previews appear once the public page is switched on in Settings.</p>'}`,
    { submit: 'Upload', onSubmit: async (d, f) => {
      const files = [...f.files.files];
      if (!files.length) throw new Error('Choose one or more photos');
      for (const file of files) await api(`/owner/properties/${pid}/photos`, { body: { data: await readFile(await shrinkImage(file)) } });
      toast(`${files.length} photo(s) added`);
      setTimeout(() => photosManager(pid), 50);
    } });
  return form;
}
async function deletePhoto(id, pid) { await api(`/owner/photos/${id}`, { method: 'DELETE' }); photosManager(pid); }
// big phone photos are resized in the browser to keep uploads fast and storage small
async function shrinkImage(file, max = 1600) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  const img = await createImageBitmap(file).catch(() => null);
  if (!img || (img.width <= max && img.height <= max && file.size < 900 * 1024)) return file;
  const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return await new Promise(ok => c.toBlob(b => ok(b || file), 'image/jpeg', 0.82));
}

// ===================== tasks & maintenance =====================
ROUTES.owner['/tasks'] = async () => {
  const [list, staff] = await Promise.all([api('/owner/tasks'), api('/owner/staff')]);
  await getProps();
  store.tasks = list; store.staff = staff;
  const show = params().get('show') || 'open';
  const rows = list.filter(t => show === 'all' || (show === 'open' ? t.status !== 'done' : t.status === 'done'));
  shell(`<div class="topbar"><h1>Tasks & maintenance</h1><button class="btn primary" onclick="taskForm()">${icon('plus')} New task</button></div>
    <div class="card row"><select class="auto" onchange="location.hash='#/tasks?show='+this.value">${[['open', 'To do'], ['done', 'Done'], ['all', 'All']].map(([v, l]) => `<option value="${v}" ${v === show ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <span class="muted small">Tip: set "repeat every" for routine jobs like AC servicing, water tank cleaning or pest control.</span></div>
    <div class="card">${rows.length ? rows.map(t => `<div class="li task ${t.status === 'done' ? 'dim' : ''}">
        <div><label class="check" style="margin:0"><input type="checkbox" ${t.status === 'done' ? 'checked' : ''} onchange="setTask(${t.id}, this.checked ? 'done' : 'open')"> <b>${esc(t.title)}</b></label>
          <div class="muted small">${[t.property_name, t.staff_name ? 'Assigned to ' + t.staff_name : '', t.repeat_days ? `Repeats every ${t.repeat_days} days` : '', t.complaint_id ? 'From a complaint' : ''].filter(Boolean).map(esc).join(' · ')}</div>
          ${t.details ? `<div class="small">${esc(t.details)}</div>` : ''}</div>
        <div class="right">${t.due_date ? `<div class="${t.status !== 'done' && t.due_date < today() ? 'bad-text' : 'muted'} small">${t.status !== 'done' && t.due_date < today() ? 'Overdue · ' : 'Due '}${fmtDate(t.due_date)}</div>` : ''}
          ${t.status === 'open' ? `<button class="btn sm" onclick="setTask(${t.id}, 'in_progress')">Start</button>` : t.status === 'in_progress' ? '<span class="badge warn">In progress</span>' : ''}
          <button class="btn sm" onclick="taskForm(${t.id})">Edit</button></div></div>`).join('') : empty('Nothing to do')}</div>`);
};
async function taskForm(id, complaintId) {
  if (!store.staff) store.staff = await api('/owner/staff');
  if (!store.props) await getProps();
  const t = store.tasks?.find(x => x.id === id) || { complaint_id: complaintId };
  const c = complaintId && store.complaints?.find(x => x.id === complaintId);
  modal(t.id ? 'Edit task' : 'New task', `
    <div class="field"><label>Task</label><input name="title" required value="${esc(t.title || (c ? `${c.category}: Room ${c.room_no}` : ''))}"></div>
    <div class="field"><label>Details</label><textarea name="details" rows="2">${esc(t.details || c?.description || '')}</textarea></div>
    <div class="two"><div class="field"><label>Assign to</label><select name="staff_id"><option value="">— Nobody —</option>${store.staff.filter(s => s.active).map(s => `<option value="${s.id}" ${s.id === t.staff_id ? 'selected' : ''}>${esc(s.name)} (${esc(s.role)})</option>`).join('')}</select></div>
      <div class="field"><label>Property</label><select name="property_id">${propOptions(store.props, t.property_id || c?.property_id, '—')}</select></div></div>
    <div class="two"><div class="field"><label>Due date</label><input name="due_date" type="date" value="${t.due_date || today()}"></div>
      <div class="field"><label>Repeat every (days)</label><input name="repeat_days" type="number" min="0" value="${t.repeat_days || ''}" placeholder="One-time"></div></div>
    ${t.complaint_id ? `<input type="hidden" name="complaint_id" value="${t.complaint_id}"><p class="muted small">Marking this done resolves the complaint and asks the guest to rate it.</p>` : ''}
    ${t.id ? `<button type="button" class="btn sm danger" onclick="deleteTask(${t.id})">Delete task</button>` : ''}`,
    { onSubmit: (d) => (t.id ? api(`/owner/tasks/${t.id}`, { method: 'PUT', body: d }) : api('/owner/tasks', { body: d }).then(() => toast('Task created'))) });
}
async function setTask(id, status) {
  const r = await api(`/owner/tasks/${id}`, { method: 'PUT', body: { status } });
  toast(status === 'done' ? (r.next ? 'Done — next one scheduled' : 'Marked done') : 'Updated');
  render();
}
async function deleteTask(id) { if (await confirmBox('Delete this task?', { ok: 'Delete', danger: true })) { await api(`/owner/tasks/${id}`, { method: 'DELETE' }); closeModal(); render(); } }

// ===================== gate & attendance =====================
const gateTabs = (tab) => `<div class="topbar"><h1>Gate & attendance</h1></div><div class="tabs-row">${[['requests', 'Leave & outpass'], ['attendance', 'Roll call'], ['visitors', 'Visitors']]
  .map(([k, l]) => `<a class="btn ${k === tab ? 'primary' : ''}" href="#/gate?tab=${k}">${l}</a>`).join('')}</div>`;
ROUTES.owner['/gate'] = async () => {
  const tab = params().get('tab') || 'requests';
  if (tab === 'visitors') { await ROUTES.owner['/visitors'](); $('.main .topbar')?.remove(); $('.main').insertAdjacentHTML('afterbegin', gateTabs('visitors') + '<div class="row" style="justify-content:flex-end;margin-bottom:1rem"><button class="btn primary" onclick="walkIn()">' + icon('plus') + ' Log walk-in visitor</button></div>'); return; }
  if (tab === 'attendance') return attendancePage();
  const list = await api('/owner/outpasses');
  shell(gateTabs('requests') + `<div class="card">${list.length ? list.map(o => `<div class="li"><div>
      <b>${esc(o.guest_name)}</b> · Room ${esc(o.room_no || '—')} ${o.kind === 'leave' ? '<span class="badge info">Leave</span>' : '<span class="badge info">Outpass</span>'} ${badge(o.status === 'pending' ? 'awaiting' : o.status)}
      <div class="muted small">${fmtDate(o.from_date)}${o.to_date !== o.from_date ? ' → ' + fmtDate(o.to_date) : ''}${o.reason ? ' · ' + esc(o.reason) : ''}${o.owner_note ? ' · Note: ' + esc(o.owner_note) : ''}</div></div>
      ${o.status === 'pending' ? `<div class="row"><button class="btn sm primary" onclick="decideOutpass(${o.id}, 'approve')">Approve</button><button class="btn sm danger" onclick="decideOutpass(${o.id}, 'reject')">Reject</button></div>` : ''}</div>`).join('')
    : empty('No requests. Guests ask for leave or a late outpass from their app; approved leave cancels their meals automatically.')}</div>`);
};
async function decideOutpass(id, decision) {
  const note = decision === 'reject' ? await promptBox('Reject request', 'Reason (sent to the guest)', '', { ok: 'Reject' }) : '';
  if (note === null) return;
  await api(`/owner/outpasses/${id}/${decision}`, { body: { note } }); toast(decision === 'approve' ? 'Approved' : 'Rejected'); render();
}
async function attendancePage() {
  const props = await getProps();
  if (!props.length) return shell(gateTabs('attendance') + `<div class="card">${empty('Add a property first.')}</div>`);
  const pid = +params().get('p') || props[0].id, date = params().get('date') || today();
  const d = await api(`/owner/attendance?property_id=${pid}&date=${date}`);
  const opt = (g, v, l) => `<label class="pill"><input type="radio" name="g${g.guest_id}" value="${v}" ${(g.status || (g.away === 'leave' ? 'leave' : '')) === v ? 'checked' : ''}><span>${l}</span></label>`;
  shell(gateTabs('attendance') + `<div class="card row"><select class="auto" onchange="location.hash='#/gate?tab=attendance&p='+this.value+'&date=${date}'">${propOptions(props, pid)}</select>
      <input type="date" class="auto" max="${today()}" value="${date}" onchange="location.hash='#/gate?tab=attendance&p=${pid}&date='+this.value">
      <button class="btn sm" onclick="markAll('present')">All present</button></div>
    <form class="card" id="roll">${d.guests.length ? d.guests.map(g => `<div class="li"><div><b>${esc(g.name)}</b> <span class="muted small">Room ${esc(g.room_no)}${g.away ? ' · on approved ' + g.away : ''}</span></div>
      <div class="row">${opt(g, 'present', 'Present')}${opt(g, 'absent', 'Absent')}${opt(g, 'leave', 'Leave')}</div></div>`).join('') + '<div class="error" hidden></div><button class="btn primary" style="margin-top:1rem">Save roll call</button>'
    : empty('No current guests in this property.')}</form>`);
  const f = $('#roll');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const marks = d.guests.map(g => ({ guest_id: g.guest_id, status: f[`g${g.guest_id}`].value })).filter(m => m.status);
    try { const r = await api('/owner/attendance', { body: { property_id: pid, date, marks } }); toast(`Saved ${r.saved} guest(s)`); }
    catch (ex) { const er = $('.error', f); er.hidden = false; er.textContent = ex.message; }
  };
}
function markAll(v) { $$('#roll input[type=radio]').forEach(r => { if (r.value === v && !$(`#roll input[name="${r.name}"]:checked`)) r.checked = true; }); }
ROUTES.owner['/attendance'] = () => { location.hash = '#/gate?tab=attendance'; };

// ===================== team access =====================
const MODULE_LABELS = { properties: 'Properties & rooms (edit)', guests: 'Guests, move-in/out, agreements', billing: 'Rent, bills & payments', leads: 'Leads & bookings', complaints: 'Complaints',
  tasks: 'Tasks & maintenance', documents: 'ID documents (KYC)', gate: 'Gate, attendance & leave', food: 'Food menu & headcount', staff: 'Staff & salaries', expenses: 'Expenses', reports: 'Reports & exports', notices: 'Notices' };
const ROLE_PRESETS = { Manager: ['properties', 'guests', 'billing', 'leads', 'complaints', 'tasks', 'documents', 'gate', 'food', 'notices'], Warden: ['complaints', 'tasks', 'gate', 'food', 'notices'],
  'Security guard': ['gate'], Cook: ['food'], Accountant: ['billing', 'expenses', 'reports'], 'Sales / bookings': ['leads', 'guests'] };
async function teamForm(staffId) {
  const { members } = await api('/owner/team');
  const m = members.find(x => x.staff_id === staffId);
  if (!m) return toast('Only current staff can get a login');
  const have = (m.permissions || '').split(',').filter(Boolean);
  const preset = ROLE_PRESETS[m.role] || [];
  const checked = m.user_id ? have : preset;
  modal(`App login – ${m.name}`, `
    ${m.user_id ? `<p>Logs in as <b>${esc(m.email)}</b></p>` : `<div class="field"><label>Their email (login)</label><input name="email" type="email" required></div>`}
    <label>They can use</label>
    <div class="perm-grid">${Object.entries(MODULE_LABELS).map(([k, l]) => `<label class="check"><input type="checkbox" name="perm_${k}" ${checked.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
    <p class="muted small">They never see Account, Team or Branding settings. Money totals on the dashboard show only with Rent or Reports access.</p>
    ${m.user_id ? `<div class="row"><button type="button" class="btn sm" onclick="resetStaffPassword(${staffId})">Reset password</button><button type="button" class="btn sm danger" onclick="removeAccess(${staffId})">Remove login</button></div>` : ''}`,
    { submit: m.user_id ? 'Save access' : 'Create login', onSubmit: async (d) => {
      const permissions = Object.keys(MODULE_LABELS).filter(k => d['perm_' + k]);
      const r = await api(`/owner/team/${staffId}`, { body: { email: d.email, permissions } });
      if (r.tempPassword) setTimeout(() => modal('Login created', `<p>Share these with <b>${esc(m.name)}</b>:</p>
        <div class="creds">Website: <b>${esc(location.origin)}</b><br>Email: <b>${esc(d.email)}</b><br>Password: <b>${esc(r.tempPassword)}</b></div>
        ${m.phone ? `<a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/91${esc(m.phone.replace(/\D/g, '').slice(-10))}?text=${encodeURIComponent(`Your Sparoo login:\n${location.origin}\nEmail: ${d.email}\nPassword: ${r.tempPassword}`)}">Send on WhatsApp</a>` : ''}`), 50);
      else toast('Access updated');
    } });
}
async function resetStaffPassword(staffId) {
  if (!await confirmBox('Set a new password? Their old one stops working and they are logged out.', { ok: 'Reset password' })) return;
  const { members } = await api('/owner/team'); const m = members.find(x => x.staff_id === staffId);
  const r = await api(`/owner/team/${staffId}/reset-password`, { method: 'POST' });
  closeModal(); credsModal('New password', m?.name || 'them', r.email, r.tempPassword, m?.phone);
}
async function removeAccess(staffId) { if (await confirmBox('Remove their login? They are logged out immediately.', { ok: 'Remove', danger: true })) { await api(`/owner/team/${staffId}`, { method: 'DELETE' }); closeModal(); toast('Login removed'); render(); } }

// ===================== branding (shown on the account page) =====================
function brandingCard() {
  return `<div class="card"><h2>Your brand</h2><p class="muted small">Shown to your guests and team in the app, and on your public listing pages.</p><form id="brandf">
    <div class="field"><label>Business name</label><input name="brand_name" placeholder="e.g. Sunrise Living" maxlength="60"></div>
    <div class="field"><label>Brand colour</label><input name="brand_color" type="color" value="#2f6fed" class="auto"></div>
    <div class="field"><label>Logo (square works best)</label><div class="row"><img id="logoPrev" class="logo-prev" alt="" hidden><input name="logo" type="file" accept="image/png,image/jpeg,image/webp"></div></div>
    <div class="error" hidden></div><div class="row"><button class="btn primary">Save brand</button><button type="button" class="btn" id="resetBrand">Use default</button></div></form></div>
    <div class="card" id="samplecard"><h2>Sample data</h2><div class="muted">Loading…</div></div>`;
}
async function wireBranding() {
  wireSample();
  const f = $('#brandf'); if (!f) return;
  const b = await api('/owner/branding');
  f.brand_name.value = b.brand_name || ''; f.brand_color.value = b.brand_color || '#2f6fed';
  if (b.has_logo) { $('#logoPrev').src = `/api/public/logo/${state.user.id}?t=${Date.now()}`; $('#logoPrev').hidden = false; }
  const refresh = async () => { Object.assign(state.user, await api('/me')); saveSession(state.token, state.user); applyBrand(); render(); };
  f.onsubmit = async (e) => {
    e.preventDefault(); const er = $('.error', f); er.hidden = true;
    try {
      const file = f.logo.files[0];
      await api('/owner/branding', { method: 'PUT', body: { brand_name: f.brand_name.value, brand_color: f.brand_color.value, logo: file ? await readFile(await shrinkImage(file, 512)) : undefined } });
      toast('Brand saved'); refresh();
    } catch (ex) { er.hidden = false; er.textContent = ex.message; }
  };
  $('#resetBrand').onclick = async () => { await api('/owner/branding', { method: 'PUT', body: { brand_name: '', brand_color: '', logo: null } }); toast('Back to default'); refresh(); };
}

// ===================== feedback (reports page) & exports =====================
async function loadFeedbackCard() {
  const el = $('#fbcard'); if (!el) return;
  const f = await api('/owner/feedback');
  el.innerHTML = `<h2>Guest feedback <span class="muted small">last 6 months</span></h2>
    ${f.avg.n ? ['overall', 'food', 'cleanliness', 'staff', 'wifi'].map(k => `<div class="li"><span>${k === 'wifi' ? 'WiFi' : cap(k)}</span><b>${stars(f.avg[k] && +f.avg[k])}</b></div>`).join('')
      + `<div class="muted small">${f.avg.n} rating(s)</div>` : '<div class="muted">No ratings yet — guests are asked at the end of every month.</div>'}
    <h3 style="margin-top:1rem">Complaints</h3>
    <div class="li"><span>Resolution rating</span><b>${f.complaints.rated ? stars(+f.complaints.rating) : '—'}</b></div>
    <div class="li"><span>Average time to resolve</span><b>${f.complaints.hours_to_resolve != null ? (+f.complaints.hours_to_resolve < 48 ? Math.round(+f.complaints.hours_to_resolve) + ' hours' : Math.round(f.complaints.hours_to_resolve / 24) + ' days') : '—'}</b></div>
    ${f.recent.filter(x => x.comment).slice(0, 5).map(x => `<div class="notice small"><b>${stars(x.overall)}</b> “${esc(x.comment)}” <span class="muted">— ${esc(x.guest_name)}, ${monthName(x.month)}</span></div>`).join('')}`;
}
async function exportFile(kind) {
  const from = $('#exFrom').value, to = $('#exTo').value;
  const res = await fetch(`/api/owner/export/${kind}?from=${from}&to=${to}`, { headers: { Authorization: 'Bearer ' + state.token } });
  if (!res.ok) return toast('Export failed');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || `${kind}.csv`;
  a.click();
}

// ===================== sample data =====================
async function wireSample() {
  const el = $('#samplecard'); if (!el) return;
  const { loaded } = await api('/owner/sample');
  el.innerHTML = loaded
    ? `<h2>Sample data</h2><p>A sample property <b>Green Valley PG (sample)</b> is in your account to explore.</p>
       <p class="muted small">Removing it deletes that property and everything in it — its rooms, sample guests, bills, staff, expenses, leads and tasks. Your own properties are not touched.</p>
       <button class="btn danger" onclick="removeSampleData()">Remove sample data</button>`
    : `<h2>Sample data</h2><p class="muted">Fill your account with a realistic sample PG — 10 guests, 6 months of bills, staff, expenses, leads, tasks and feedback — to try every feature. Remove it in one click when you're done.</p>
       <button class="btn primary" onclick="loadSampleData()">Load sample data</button>`;
}
async function loadSampleData() {
  const btn = event?.target; if (btn) { btn.disabled = true; btn.textContent = 'Loading… (about 10 seconds)'; }
  try {
    const r = await api('/owner/sample', { body: {} });
    await getProps();
    if (location.hash !== '#/' && location.hash !== '') { history.replaceState(null, '', location.pathname + '#/'); }
    await render();                       // dashboard behind the message already shows the sample PG
    modal('Sample data loaded', `<p><b>Green Valley PG (sample)</b> is ready, with rooms, guests, six months of bills, staff, leads and tasks.</p>
      <p>To see the <b>guest app</b>, log out and log in as a sample guest:</p>
      <div class="creds">Email: <b>${esc(r.guest_login.email)}</b><br>Password: <b>${esc(r.guest_login.password)}</b></div>
      <p class="muted small">Note this password down — it is shown only once. Remove everything later from Account → Sample data.</p>`, { submit: 'Explore', onSubmit: async () => {} });
  } catch (e) { toast(e.message, 'error'); if (btn) { btn.disabled = false; btn.textContent = 'Load sample data'; } }
}
async function removeSampleData() {
  if (!await confirmBox('Remove the sample property and everything in it? Your own properties are not affected.', { ok: 'Remove', danger: true })) return;
  await api('/owner/sample', { method: 'DELETE' });
  toast('Sample data removed'); render();
}

// dashboard quick actions: open the form, loading anything it needs first
async function quickAction(fn) {
  if (fn === 'expenseForm()' || fn === 'noticeForm()' || fn === 'leadForm()') await getProps();
  if (fn === 'leadForm()' && !store.leads) { const r = await api('/owner/leads'); store.leads = r.items; store.leadSources = r.sources; }
  if (fn === 'taskForm()') { store.tasks = store.tasks || []; }
  ({ 'guestForm()': () => guestForm(), 'expenseForm()': () => expenseForm(), 'taskForm()': () => taskForm(), 'noticeForm()': () => noticeForm(), 'leadForm()': () => leadForm() })[fn]();
}
