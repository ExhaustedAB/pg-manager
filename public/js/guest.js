NAV.guest = [['#/', 'My stay'], ['#/rent', 'Rent & bills'], ['#/food', 'Food'], ['#/complaints', 'Complaints'],
  ['#/leave', 'Leave & outpass'], ['#/visitors', 'Visitors'], ['#/documents', 'Documents'], ['#/feedback', 'Feedback'],
  ['#/notices', 'Notices'], ['#/account', 'Account']];

ROUTES.guest['/'] = async () => {
  const d = await api('/guest/home');
  if (!d.tenancy) return shell(`<div class="card">${empty(`<h2>No active stay</h2>You're not currently assigned to a room.${d.lastStay ? `<br>Your last stay: ${esc(d.lastStay.property_name)}, Room ${esc(d.lastStay.room_no)} (until ${fmtDate(d.lastStay.end_date)}).
    ${d.lastStay.deposit_refund != null ? `<br>Deposit settlement: <b>${d.lastStay.deposit_refund >= 0 ? 'refund ' + inr(d.lastStay.deposit_refund) : 'payable ' + inr(-d.lastStay.deposit_refund)}</b>` : ''}` : ''}<br><a href="#/rent">See past bills →</a>`)}</div>`);
  const t = d.tenancy, due = d.unpaid.filter(i => i.status === 'due'), total = due.reduce((s, i) => s + i.amount, 0);
  const todo = [];
  if (!d.docsCount) todo.push(['file', 'Upload your ID proof', 'Needed for police verification', '#/documents']);
  if (!t.agreement_accepted_at) todo.push(['check', 'Sign your rental agreement', 'Takes a minute — sign with your finger', '#/documents']);
  shell(`<div class="topbar"><div><h1>Hi, ${esc(state.user.name.split(' ')[0])}</h1><div class="muted">${esc(t.property_name)} · Room ${esc(t.room_no)}</div></div></div>
    ${todo.length ? `<div class="card todo"><h2>To do</h2>${todo.map(([ic, l, sub, h]) => `<a class="li li-link" href="${h}"><span class="li-l"><span class="sic s-blue">${icon(ic)}</span><span><b>${l}</b><div class="muted small">${sub}</div></span></span><span class="chev">›</span></a>`).join('')}</div>` : ''}
    ${due.length ? `<div class="card due-card"><div class="row between"><div><div class="muted">Amount due (${due.length} bill${due.length > 1 ? 's' : ''})</div>
        <div class="big">${inr(total)}</div><div class="muted">Earliest due ${fmtDate(due[0].due_date)}${due[0].due_date < today() ? ' · <b class="bad-text">overdue</b>' : ''}</div></div>
        <a class="btn primary" href="#/rent">Pay now</a></div></div>`
      : d.unpaid.length ? `<div class="card status-line">${icon('clock')}<span>Your payment is being verified by the owner.</span></div>` : `<div class="card status-line ok-line">${icon('checkcircle')}<span>All bills paid. Thank you.</span></div>`}
    <div class="grid wide">
      <div class="card"><h2>Today's menu</h2>${d.menuToday.length ? MEALS.map(m => { const x = d.menuToday.find(y => y.meal === m); return x ? `<div class="li"><span class="muted">${cap(m)}</span><span>${esc(x.items)}</span></div>` : ''; }).join('') : '<div class="muted">No menu posted.</div>'}
        <a href="#/food">Weekly menu & skip meals →</a></div>
      <div class="card"><h2>My room</h2>
        <p><b>Room ${esc(t.room_no)}</b> · ${esc(t.room_type)}<br>${inr(t.rent)}/month · Deposit ${inr(t.deposit)}<br><span class="muted">Since ${fmtDate(t.start_date)}</span></p>
        <p class="muted">Roommates: ${d.roommates.map(r => esc(r.name)).join(', ') || 'none'}</p>
        ${t.planned_exit_date ? `<p>Moving out on <b>${fmtDate(t.planned_exit_date)}</b></p>` : ''}</div>
      <div class="card"><h2>Property</h2><p><b>${esc(t.property_name)}</b><br>${esc(t.address)}${t.city ? ', ' + esc(t.city) : ''}</p>
        <p>Owner: ${esc(t.owner_name)}${t.owner_phone ? `<br><a href="tel:${esc(t.owner_phone)}">${icon('phone')} ${esc(t.owner_phone)}</a>` : ''}</p></div>
      <div class="card"><h2>Latest notices</h2>${d.notices.length ? d.notices.map(n => `<div class="notice"><b>${esc(n.title)}</b><div class="pre">${esc(n.body)}</div><div class="muted">${fmtDate(n.created_at)}</div></div>`).join('') : '<div class="muted">No notices.</div>'}</div>
      <div class="card"><h2>Need something fixed?</h2><p class="muted">${d.openComplaints} open request(s)</p><button class="btn primary" onclick="complaintForm()">Raise a complaint</button></div>
      <div class="card"><h2>Expecting a visitor?</h2><p class="muted">Pre-register them so the gate knows.</p><button class="btn" onclick="visitorForm()">+ Add visitor</button></div>
    </div>`);
};

// ---------------- rent ----------------
ROUTES.guest['/rent'] = async () => {
  const list = await api('/guest/invoices');
  store.inv = list;
  shell(`<div class="topbar"><h1>Rent & bills</h1></div>
    ${list.length ? list.map(i => `<div class="card bill">
      <div class="row between"><div><b>${monthName(i.month)}</b>${i.is_rent ? '' : ' <span class="badge info">Extra charges</span>'}<div class="muted small">Room ${esc(i.room_no)} · due ${fmtDate(i.due_date)}</div></div>
        <div class="right"><div class="big-ish">${inr(i.amount)}</div>${badge(i.status)}${i.status === 'due' && i.due_date < today() ? ' <span class="badge bad">Overdue</span>' : ''}</div></div>
      <div class="items">${i.items.map(it => `<div><span>${esc(it.description)}</span><span>${inr(it.amount)}</span></div>`).join('')}</div>
      ${i.payment_ref || i.method ? `<div class="muted small">${esc(i.method || '')} ${i.payment_ref ? '· ' + esc(i.payment_ref) : ''} ${i.paid_at ? '· ' + fmtDate(i.paid_at) : ''}</div>` : ''}
      <div class="row" style="margin-top:.5rem">${i.status === 'due' ? `<button class="btn primary" onclick="payRent(${i.id})">Pay ${inr(i.amount)}</button>` : ''}
        ${i.status === 'paid' ? `<button class="btn sm" onclick="receipt(${i.id})">${icon('receipt')} Receipt</button>` : ''}</div></div>`).join('')
      : `<div class="card">${empty('No bills yet.')}</div>`}`);
};
function payRent(id) {
  const i = store.inv.find(x => x.id === id), rz = state.config.razorpay;
  const upi = i.upi_id ? `upi://pay?pa=${encodeURIComponent(i.upi_id)}&pn=${encodeURIComponent(i.property_name)}&am=${i.amount}&cu=INR&tn=${encodeURIComponent('Rent ' + i.month)}` : '';
  modal(`Pay ${inr(i.amount)}`, `
    ${rz ? `<div class="pay-opt"><b>Pay online</b><p class="muted small">UPI, cards, net banking or wallets — confirmed instantly.</p>
      <button type="button" class="btn primary block" id="rzbtn">Pay ${inr(i.amount)} online</button></div><div class="or">or pay directly and tell your owner</div>` : ''}
    <div class="pay-opt">${i.upi_id ? `<p>1. Pay to UPI ID <b>${esc(i.upi_id)}</b></p><p><a class="btn ${rz ? '' : 'primary'}" href="${esc(upi)}">Open UPI app</a> <span class="muted small">(on your phone)</span></p>`
      : '<p>1. Pay your owner by UPI, bank transfer or cash.</p>'}
    <p>2. Enter the transaction reference so your owner can verify it.</p>
    <div class="two"><div class="field"><label>Method</label><select name="method"><option>UPI</option><option>Bank transfer</option><option>Cash</option></select></div>
    <div class="field"><label>Transaction ID / UTR</label><input name="payment_ref" placeholder="12-digit UTR or 'cash'"></div></div></div>`,
    { submit: "I've paid", onSubmit: async (d) => {
      if (!d.payment_ref) throw new Error('Enter the transaction reference');
      await api(`/guest/invoices/${id}/pay`, { body: d }); toast('Sent to owner for verification');
    } });
  if (rz) $('#rzbtn').onclick = () => payOnline(i);
}
function loadScript(src) {
  return new Promise((ok, err) => { if ($(`script[src="${src}"]`)) return ok(); const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => err(new Error('Could not load payment page. Check your internet connection.')); document.head.appendChild(s); });
}
async function payOnline(i) {
  try {
    await loadScript('https://checkout.razorpay.com/v1/checkout.js');
    const o = await api(`/guest/invoices/${i.id}/razorpay-order`, { body: {} });
    closeModal();
    new window.Razorpay({
      key: o.key_id, order_id: o.order_id, amount: o.amount, currency: 'INR', name: i.property_name, description: `Rent ${monthName(i.month)}`,
      prefill: { name: o.name, email: o.email, contact: o.phone }, theme: { color: '#2f6fed' },
      handler: async (resp) => {
        try { await api(`/guest/invoices/${i.id}/razorpay-verify`, { body: resp }); toast('Payment successful'); }
        catch (e) { toast('Payment received but not verified yet — it will update shortly'); }
        render();
      },
    }).open();
  } catch (e) { toast(e.message, 'error'); }
}
function receipt(id) {
  const i = store.inv.find(x => x.id === id);
  const w = window.open('', '_blank');
  w.document.write(`<!doctype html><title>Receipt #${i.id}</title><link rel="stylesheet" href="/styles.css"><body class="print"><article class="receipt">
    <h2>Payment Receipt</h2><p><b>${esc(i.property_name)}</b><br><span class="muted">${esc(i.address || '')}</span></p><hr>
    <p>Received from <b>${esc(state.user.name)}</b> · Room ${esc(i.room_no)}<br>Bill: ${monthName(i.month)}</p>
    <div class="items">${i.items.map(it => `<div><span>${esc(it.description)}</span><span>${inr(it.amount)}</span></div>`).join('')}<div class="total"><span>Total paid</span><span>${inr(i.amount)}</span></div></div>
    <p>Paid via ${esc(i.method || '')}${i.payment_ref ? ' (' + esc(i.payment_ref) + ')' : ''} on ${fmtDate(i.paid_at)}</p><hr>
    <p class="muted small">Receipt #${i.id} · generated by PG Manager</p></article>
    <p class="noprint"><button class="btn primary" onclick="print()">Print / Save as PDF</button></p></body>`);
  w.document.close();
}

// ---------------- food ----------------
ROUTES.guest['/food'] = async () => {
  const { menu, skips } = await api('/guest/food');
  const days = Array.from({ length: 7 }, (_, n) => addDays(today(), n));
  const item = (date, meal) => menu.find(m => m.day === new Date(date + 'T00:00:00').getDay() && m.meal === meal)?.items;
  shell(`<div class="topbar"><h1>Food</h1></div>
    <p class="muted">Untick a meal if you won't eat it — it helps the kitchen cook the right amount. Changes are allowed from tomorrow onward.</p>
    ${days.map((date, n) => `<div class="card day"><h3>${n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : DAYS[new Date(date + 'T00:00:00').getDay()]} <span class="muted small">${fmtDate(date)}</span></h3>
      ${MEALS.map(m => { const skipping = skips.some(s => s.date === date && s.meal === m); return `<label class="meal ${skipping ? 'skip' : ''}">
        <input type="checkbox" ${skipping ? '' : 'checked'} ${n === 0 ? 'disabled' : ''} onchange="toggleMeal('${date}','${m}',!this.checked,this)">
        <span class="mname">${cap(m)}</span><span>${esc(item(date, m) || '—')}</span></label>`; }).join('')}</div>`).join('')}`);
};
async function toggleMeal(date, meal, skip, el) {
  try { await api('/guest/food/skip', { body: { date, meal, skip } }); el.closest('.meal').classList.toggle('skip', skip); toast(skip ? `Skipping ${meal}` : `${cap(meal)} back on`); }
  catch (e) { el.checked = !el.checked; toast(e.message, 'error'); }
}

// ---------------- complaints ----------------
ROUTES.guest['/complaints'] = async () => {
  const list = await api('/guest/complaints');
  shell(`<div class="topbar"><h1>My complaints</h1><button class="btn primary" onclick="complaintForm()">${icon('plus')} New complaint</button></div>
    ${list.length ? list.map(c => `<div class="card"><div class="row between"><div>${badge(c.status)} <b>${esc(c.category)}</b></div><span class="muted">${fmtDate(c.created_at)}</span></div>
      <p>${esc(c.description)}</p>${c.owner_note ? `<p class="reply"><b>Owner:</b> ${esc(c.owner_note)}</p>` : ''}
      ${c.status === 'resolved' ? (c.rating ? `<p class="small">Your rating: <span class="stars">${'★'.repeat(c.rating)}${'☆'.repeat(5 - c.rating)}</span></p>`
        : `<button class="btn sm" onclick="rateComplaint(${c.id})">${icon('star')} Rate how this was handled</button>`) : ''}</div>`).join('')
      : `<div class="card">${empty('No complaints raised. Something broken? Let your owner know.')}</div>`}`);
};
function complaintForm() {
  modal('Raise a complaint', `<div class="field"><label>Category</label><select name="category">${['Electrical', 'Plumbing', 'WiFi', 'Cleaning', 'Food', 'Furniture', 'Security', 'Other'].map(c => `<option>${c}</option>`).join('')}</select></div>
    <div class="field"><label>Describe the problem</label><textarea name="description" required></textarea></div>`,
    { submit: 'Submit', onSubmit: async (d) => { await api('/guest/complaints', { body: d }); toast('Complaint sent to owner'); } });
}

// ---------------- visitors ----------------
ROUTES.guest['/visitors'] = async () => {
  const list = await api('/guest/visitors');
  shell(`<div class="topbar"><h1>My visitors</h1><button class="btn primary" onclick="visitorForm()">${icon('plus')} Add visitor</button></div>
    <div class="card">${list.length ? list.map(v => `<div class="li"><div><b>${esc(v.visitor_name)}</b> ${badge(v.status)}<div class="muted small">${v.purpose ? esc(v.purpose) + ' · ' : ''}${v.in_time ? 'Arrived ' + fmtTime(v.in_time) : 'Expected ' + fmtDate(v.expected_on)}${v.out_time ? ' · Left ' + fmtTime(v.out_time) : ''}</div></div>
      ${v.status === 'expected' ? `<button class="btn sm" onclick="cancelVisitor(${v.id})">Cancel</button>` : ''}</div>`).join('') : empty('No visitors yet.')}</div>`);
};
function visitorForm() {
  modal('Pre-register a visitor', `<div class="two"><div class="field"><label>Visitor name</label><input name="visitor_name" required></div><div class="field"><label>Mobile</label><input name="phone" inputmode="tel"></div></div>
    <div class="two"><div class="field"><label>Date</label><input name="expected_on" type="date" value="${today()}" min="${today()}" required></div>
      <div class="field"><label>Purpose</label><input name="purpose" placeholder="Family visit, friend…"></div></div>`,
    { submit: 'Add visitor', onSubmit: async (d) => { await api('/guest/visitors', { body: d }); toast('Owner notified'); } });
}
async function cancelVisitor(id) { await api(`/guest/visitors/${id}`, { method: 'DELETE' }); render(); }

// ---------------- documents, agreement, notice to vacate ----------------
ROUTES.guest['/documents'] = async () => {
  const [docs, home] = await Promise.all([api('/guest/documents'), api('/guest/home')]);
  const t = home.tenancy;
  const agreement = t ? await api(`/agreement/${t.id}`) : null;
  store.agreement = agreement;
  shell(`<div class="topbar"><h1>Documents</h1></div>
    <div class="card"><div class="row between"><h2>ID proof (KYC)</h2><button class="btn primary" onclick="uploadForm()">${icon('plus')} Upload</button></div>
      <p class="muted small">Required for police verification. JPG, PNG or PDF up to 5 MB. Only you and your PG owner can see these.</p>
      ${docs.items.length ? docs.items.map(d => `<div class="li"><div><b>${esc(d.doc_type)}</b> ${badge(d.status)}<div class="muted small">${esc(d.original_name)} · ${fmtDate(d.uploaded_at)}${d.note ? ` · <b>${esc(d.note)}</b>` : ''}</div></div>
        <div class="row"><button class="btn sm" onclick="openFile('/documents/${d.id}/file')">View</button>${d.status !== 'verified' ? `<button class="btn sm danger" onclick="deleteDoc(${d.id})">Delete</button>` : ''}</div></div>`).join('') : empty('No documents uploaded yet.')}
      <span hidden id="doctypes">${esc(JSON.stringify(docs.types))}</span></div>
    ${agreement ? `<div class="card"><div class="row between"><h2>Rental agreement</h2><button class="btn sm" onclick="printAgreement(store.agreement)">Print / PDF</button></div>
      ${agreementHtml(agreement)}
      ${agreement.agreement_accepted_at ? '' : `<form id="sign" class="sign-form"><label class="check"><input type="checkbox" name="agree"> I have read and agree to the terms above.</label>
        <div class="field"><label>Type your full name (${esc(state.user.name)})</label><input name="signed_name" required autocomplete="off"></div>
        <div class="field"><label>Sign below with your finger or mouse</label><canvas class="sigpad" id="sigpad"></canvas>
          <button type="button" class="btn sm" id="sigclear">Clear</button></div>
        <div class="error" hidden></div><button class="btn primary">Sign agreement</button></form>`}</div>
    <div class="card"><h2>Moving out?</h2>${t.planned_exit_date
      ? `<p>You've given notice to move out on <b>${fmtDate(t.planned_exit_date)}</b> (given ${fmtDate(t.notice_given_on)}).</p><button class="btn" onclick="withdrawNotice()">Withdraw notice</button>`
      : `<p class="muted">Notice period: ${agreement.notice_period_days} days. Your deposit is refunded after adjusting any dues.</p><button class="btn" onclick="giveNotice(${agreement.notice_period_days})">Give notice to vacate</button>`}</div>` : ''}`);
  loadSignatures();
  const f = $('#sign');
  const pad = f && signaturePad($('#sigpad'));
  if (f) $('#sigclear').onclick = () => pad.clear();
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      if (pad.isEmpty()) throw new Error('Please sign in the box');
      await api('/guest/agreement/accept', { body: { ...formData(f), signature: pad.toDataURL() } }); toast('Agreement signed'); render();
    }
    catch (ex) { const er = $('.error', f); er.hidden = false; er.textContent = ex.message; }
  };
};
function uploadForm() {
  const types = JSON.parse($('#doctypes').textContent);
  modal('Upload ID proof', `<div class="field"><label>Document type</label><select name="doc_type">${types.map(t => `<option>${t}</option>`).join('')}</select></div>
    <div class="field"><label>File (photo or PDF)</label><input name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" required></div>`,
    { submit: 'Upload', onSubmit: async (d, form) => {
      const file = form.file.files[0];
      if (!file) throw new Error('Choose a file');
      if (file.size > 5 * 1024 * 1024) throw new Error('File is larger than 5 MB');
      const data = await new Promise((ok, err) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = err; r.readAsDataURL(file); });
      await api('/guest/documents', { body: { doc_type: d.doc_type, filename: file.name, data } });
      toast('Uploaded — your owner will verify it');
    } });
}
async function deleteDoc(id) { if (await confirmBox('Delete this document?', { ok: 'Delete', danger: true })) { await api(`/guest/documents/${id}`, { method: 'DELETE' }); render(); } }
function giveNotice(days) {
  modal('Notice to vacate', `<div class="field"><label>Planned move-out date</label><input name="planned_exit_date" type="date" min="${addDays(today(), 1)}" value="${addDays(today(), days)}" required></div>
    <p class="muted small">Your notice period is ${days} days. Leaving earlier may affect your deposit refund as per the agreement.</p>`,
    { submit: 'Give notice', onSubmit: async (d) => { const r = await api('/guest/notice-to-vacate', { body: d }); toast(r.short ? 'Notice sent (shorter than notice period)' : 'Notice sent to owner'); } });
}
async function withdrawNotice() { if (await confirmBox('Withdraw your move-out notice?', { ok: 'Withdraw notice' })) { await api('/guest/notice-to-vacate', { method: 'DELETE' }); render(); } }

ROUTES.guest['/notices'] = async () => {
  const list = await api('/guest/notices');
  shell(`<div class="topbar"><h1>Notices</h1></div><div class="card">${list.length ? list.map(n => `<div class="notice"><b>${esc(n.title)}</b><div class="pre">${esc(n.body)}</div><div class="muted">${fmtDate(n.created_at)}</div></div>`).join('') : empty('No notices from your PG.')}</div>`);
};

const starInput = (name, label, val = 0) => `<div class="field"><label>${label}</label><div class="star-input">${[5, 4, 3, 2, 1].map(n => `<input type="radio" id="${name}${n}" name="${name}" value="${n}" ${+val === n ? 'checked' : ''}><label for="${name}${n}" title="${n} star${n > 1 ? 's' : ''}">★</label>`).join('')}</div></div>`;

function rateComplaint(id) {
  modal('How was it handled?', starInput('rating', 'Your rating') + `<div class="field"><label>Comment (optional)</label><input name="comment"></div>`,
    { submit: 'Submit', onSubmit: async (d) => { if (!d.rating) throw new Error('Choose 1 to 5 stars'); await api(`/guest/complaints/${id}/rate`, { body: d }); toast('Thanks for the feedback!'); } });
}

// ---------------- leave & outpass ----------------
ROUTES.guest['/leave'] = async () => {
  const list = await api('/guest/outpasses');
  shell(`<div class="topbar"><h1>Leave & outpass</h1><button class="btn primary" onclick="outpassForm()">${icon('plus')} New request</button></div>
    <p class="muted">Going home or staying out late? Ask here. When leave is approved, your meals for those days are cancelled automatically.</p>
    <div class="card">${list.length ? list.map(o => `<div class="li"><div><b>${o.kind === 'leave' ? 'Leave' : 'Outpass'}</b> ${badge(o.status === 'pending' ? 'awaiting' : o.status)}
        <div class="muted small">${fmtDate(o.from_date)}${o.to_date !== o.from_date ? ' → ' + fmtDate(o.to_date) : ''}${o.reason ? ' · ' + esc(o.reason) : ''}${o.owner_note ? ' · Owner: ' + esc(o.owner_note) : ''}</div></div>
        ${o.status === 'pending' ? `<button class="btn sm" onclick="cancelOutpass(${o.id})">Cancel</button>` : ''}</div>`).join('') : empty('No requests yet.')}</div>`);
};
function outpassForm() {
  modal('New request', `<div class="field"><label>Type</label><select name="kind" onchange="this.form.to_date.closest('.field').hidden = this.value !== 'leave'">
      <option value="leave">Leave (away overnight)</option><option value="outpass">Outpass (out late today / one day)</option></select></div>
    <div class="two"><div class="field"><label>From</label><input name="from_date" type="date" min="${today()}" value="${addDays(today(), 1)}" required></div>
      <div class="field"><label>Back on</label><input name="to_date" type="date" min="${today()}" value="${addDays(today(), 3)}"></div></div>
    <div class="field"><label>Reason</label><input name="reason" placeholder="e.g. Going home for Diwali"></div>`,
    { submit: 'Send request', onSubmit: async (d) => { await api('/guest/outpasses', { body: d }); toast('Sent to your PG'); } });
}
async function cancelOutpass(id) { await api(`/guest/outpasses/${id}`, { method: 'DELETE' }); render(); }

// ---------------- monthly feedback ----------------
ROUTES.guest['/feedback'] = async () => {
  const { month, items } = await api('/guest/feedback');
  const cur = items.find(f => f.month === month) || {};
  shell(`<div class="topbar"><h1>Feedback</h1></div>
    <form class="card" id="fbf"><h2>How was ${monthName(month)}?</h2><p class="muted small">Your PG sees the ratings to improve things. You can update this any time this month.</p>
      ${starInput('overall', 'Overall', cur.overall)}${starInput('food', 'Food', cur.food)}${starInput('cleanliness', 'Cleanliness', cur.cleanliness)}
      ${starInput('staff', 'Staff behaviour', cur.staff)}${starInput('wifi', 'WiFi', cur.wifi)}
      <div class="field"><label>Anything to tell the owner?</label><textarea name="comment" rows="3">${esc(cur.comment || '')}</textarea></div>
      <div class="error" hidden></div><button class="btn primary">${cur.overall ? 'Update' : 'Submit'} feedback</button></form>
    ${items.filter(f => f.month !== month).length ? `<div class="card"><h2>Earlier months</h2>${items.filter(f => f.month !== month).map(f => `<div class="li"><span>${monthName(f.month)}</span><span class="stars">${'★'.repeat(f.overall)}${'☆'.repeat(5 - f.overall)}</span></div>`).join('')}</div>` : ''}`);
  $('#fbf').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/guest/feedback', { body: formData(e.target) }); toast('Feedback saved — thank you'); render(); }
    catch (ex) { const er = $('#fbf .error'); er.hidden = false; er.textContent = ex.message; }
  };
};
