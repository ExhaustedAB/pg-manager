// ---------------- helpers ----------------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => (n < 0 ? '−' : '') + '₹' + Math.abs(Number(n || 0)).toLocaleString('en-IN');
const monthName = (m) => m ? new Date(m + '-01T00:00:00').toLocaleString('en-IN', { month: 'long', year: 'numeric' }) : '';
const monthShort = (m) => new Date(m + '-01T00:00:00').toLocaleString('en-IN', { month: 'short' });
// server timestamps are UTC "YYYY-MM-DD HH:MM:SS"; plain dates are "YYYY-MM-DD"
const parseTs = (d) => d.length === 10 ? new Date(d + 'T00:00:00') : new Date(d.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? '' : 'Z'));
const fmtDate = (d) => d ? parseTs(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const fmtTime = (d) => d ? parseTs(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const ymd = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const today = () => ymd();
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const thisMonth = () => today().slice(0, 7);
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MEALS = ['breakfast', 'lunch', 'dinner'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const params = () => new URLSearchParams(location.hash.split('?')[1] || '');
const store = {}; // per-page lookups so onclick handlers can pass ids instead of data

let state = { token: null, user: null, config: { razorpay: null, channels: {} } };
try { state.token = localStorage.getItem('pg_token'); state.user = JSON.parse(localStorage.getItem('pg_user') || 'null'); } catch {}

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) { logout(); throw new Error('Session expired, please log in again'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2800);
}
const formData = (form) => {
  const d = Object.fromEntries(new FormData(form).entries());
  $$('input[type=checkbox][name]', form).forEach(c => { d[c.name] = c.checked; });
  return d;
};

function badge(status) {
  const map = {
    paid: ['ok', 'Paid'], due: ['bad', 'Due'], pending_verification: ['warn', 'Verifying'],
    open: ['bad', 'Open'], in_progress: ['warn', 'In progress'], resolved: ['ok', 'Resolved'],
    active: ['ok', 'Active'], ended: ['info', 'Moved out'], pending: ['warn', 'Pending review'],
    verified: ['ok', 'Verified'], rejected: ['bad', 'Rejected'], expected: ['info', 'Expected'],
    in: ['ok', 'Inside'], out: ['info', 'Left'], cancelled: ['info', 'Cancelled'],
    approved: ['ok', 'Approved'], awaiting: ['warn', 'Awaiting approval'], done: ['ok', 'Done'],
  };
  const [cls, label] = map[status] || ['info', status];
  return `<span class="badge ${cls}">${label}</span>`;
}
const empty = (msg) => `<div class="empty">${msg}</div>`;

// modal(title, html, { submit, onSubmit, wide, noFooter }) — onSubmit gets form data; throw to show an error
function modal(title, bodyHtml, { submit = 'Save', onSubmit, wide = false, noFooter = false } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="overlay"><form class="modal ${wide ? 'wide' : ''}" novalidate-off><div class="modal-head"><h2>${esc(title)}</h2>
    <button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>${bodyHtml}
    <div class="error" hidden></div>
    ${noFooter ? '' : `<div class="actions"><button type="button" class="btn" data-close>Cancel</button>${onSubmit ? `<button class="btn primary">${esc(submit)}</button>` : ''}</div>`}</form></div>`;
  const form = $('form', root), err = $('.error', root);
  const close = () => (root.innerHTML = '');
  $$('[data-close]', root).forEach(b => b.onclick = close);
  $('.overlay', root).onmousedown = (e) => { if (e.target.classList.contains('overlay')) close(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!onSubmit) return close();
    const btn = $('.actions .primary', root); if (btn) btn.disabled = true;
    try { const keep = await onSubmit(formData(form), form); if (keep !== 'keep') { close(); render(); } }
    catch (ex) { err.hidden = false; err.textContent = ex.message; }
    finally { if (btn) btn.disabled = false; }
  };
  form.querySelector('input:not([type=hidden]),select,textarea')?.focus();
  return form;
}
const closeModal = () => ($('#modal-root').innerHTML = '');

// ---------------- auth ----------------
function saveSession(token, user) {
  state.token = token; state.user = user;
  try { localStorage.setItem('pg_token', token); localStorage.setItem('pg_user', JSON.stringify(user)); } catch {}
}
function logout() {
  if (state.token) fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + state.token } });
  state.token = null; state.user = null;
  try { localStorage.removeItem('pg_token'); localStorage.removeItem('pg_user'); } catch {}
  history.replaceState(null, '', location.pathname); render();
}

function authPage(mode = 'login') {
  $('#app').innerHTML = `<div class="auth"><div class="card">
    <h1>🏠 PG Manager</h1><p class="muted">Manage your PG, hostel or rental rooms — and give your guests their own app.</p>
    <div class="tabs"><button class="btn ${mode === 'login' ? 'primary' : ''}" data-mode="login">Log in</button>
      <button class="btn ${mode === 'register' ? 'primary' : ''}" data-mode="register">Register as owner</button></div>
    <form id="authform">
      ${mode === 'register' ? `<div class="field"><label>Full name</label><input name="name" required autocomplete="name"></div>
        <div class="field"><label>Mobile number</label><input name="phone" inputmode="tel" autocomplete="tel"></div>` : ''}
      <div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div>
      <div class="field"><label>Password</label><input name="password" type="password" required minlength="6" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}"></div>
      <div class="error" hidden></div>
      <button class="btn primary block">${mode === 'login' ? 'Log in' : 'Create owner account'}</button>
    </form>
    ${mode === 'login' ? `<div class="demo"><b>Demo accounts</b><br>Owner: owner@demo.com / owner123<br>Guest: guest@demo.com / guest123
      <div class="muted" style="margin-top:.35rem">Guests get their login from the PG owner.</div></div>` : ''}
  </div></div>`;
  $$('[data-mode]').forEach(b => b.onclick = () => authPage(b.dataset.mode));
  $('#authform').onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(e.target), err = $('.error');
    try {
      if (mode === 'register') await api('/register', { body: d });
      const r = await api('/login', { body: { email: d.email, password: d.password } });
      saveSession(r.token, r.user); try { Object.assign(state.user, await api('/me')); saveSession(state.token, state.user); } catch {} history.replaceState(null, '', location.pathname + '#/'); render();
    } catch (ex) { err.hidden = false; err.textContent = ex.message; }
  };
}

// ---------------- shell ----------------
const NAV = { owner: [], guest: [] };   // filled by owner.js / guest.js: [hash, label, icon, section]
const ROUTES = { owner: {}, guest: {} };
let unread = 0;

// team members (role 'staff') use the owner screens, limited to the sections they were given
const appRole = () => (state.user.role === 'staff' ? 'owner' : state.user.role);
const can = (m) => state.user.role !== 'staff' || !m || m === 'any' || (state.user.perms || []).includes(m);
const isOwner = () => state.user.role === 'owner';

// white label: the owner's brand colour, name and logo
function applyBrand() {
  const b = state.user?.brand, root = document.documentElement;
  if (b?.brand_color) { root.style.setProperty('--primary', b.brand_color); root.style.setProperty('--series-1', b.brand_color); }
  else { root.style.setProperty('--primary', ''); root.style.setProperty('--series-1', ''); }
  document.title = b?.brand_name || 'PG Manager';
}
const brandBlock = () => {
  const b = state.user.brand;
  const logo = b?.has_logo ? `<img class="logo" src="/api/public/logo/${b.owner_id}" alt="">` : '🏠';
  return `${logo} ${esc(b?.brand_name || 'PG Manager')}`;
};

function shell(content, { title } = {}) {
  const role = state.user.role, nav = NAV[appRole()].filter(n => can(n[3]));
  const route = (location.hash.split('?')[0] || '#/').replace(/^#?$/, '#/');
  const cur = nav.slice().reverse().find(([h]) => h === '#/' ? route === '#/' : route.startsWith(h))?.[0];
  const curLabel = title || nav.find(([h]) => h === cur)?.[1] || '';
  $('#app').innerHTML = `<div class="shell">
    <header class="mobilebar"><button class="icon-btn" onclick="toggleDrawer(true)" aria-label="Menu">☰</button><b>${esc(curLabel)}</b>
      <a class="icon-btn bell" href="#/notifications" aria-label="Notifications">🔔${unread ? `<span class="dot">${unread > 9 ? '9+' : unread}</span>` : ''}</a></header>
    <div class="scrim" onclick="toggleDrawer(false)"></div>
    <aside class="side">
      <div class="brand">${brandBlock()}<small>${role === 'owner' ? 'Owner' : role === 'staff' ? 'Team' : 'Guest'} · ${esc(state.user.name)}</small></div>
      <nav class="nav">${nav.map(([h, l, i]) => `<a href="${h}" class="${h === cur ? 'active' : ''}"><span class="ni">${i}</span>${l}</a>`).join('')}
        <a href="#/notifications" class="${route === '#/notifications' ? 'active' : ''}"><span class="ni">🔔</span>Notifications${unread ? ` <span class="count">${unread}</span>` : ''}</a></nav>
      <div class="spacer"></div>
      <button class="btn" style="margin:.5rem" onclick="logout()">Log out</button>
    </aside>
    <main class="main">${content}</main></div>`;
  $('.main').focus?.();
}
function toggleDrawer(open) { $('.shell')?.classList.toggle('drawer-open', open); }

async function refreshUnread() {
  if (!state.token) return;
  try {
    const n = (await api('/notifications')).unread;
    if (n !== unread) { unread = n; const d = $('.bell'); if (d) d.innerHTML = '🔔' + (n ? `<span class="dot">${n > 9 ? '9+' : n}</span>` : ''); }
  } catch {}
}
setInterval(refreshUnread, 60000);

async function notificationsPage() {
  const { items } = await api('/notifications');
  if (items.some(n => !n.read_at)) { await api('/notifications/read', { body: {} }); unread = 0; }
  shell(`<div class="topbar"><h1>Notifications</h1></div>
    <div class="card">${items.length ? items.map(n => `<a class="notif ${n.read_at ? '' : 'unread'}" href="${esc(n.link || '#/')}">
      <b>${esc(n.title)}</b>${n.body ? `<div>${esc(n.body)}</div>` : ''}<div class="muted">${fmtTime(n.created_at)}</div></a>`).join('') : empty('No notifications yet.')}</div>
    <p class="muted">Channels: in-app${Object.entries(state.config.channels).filter(([k, v]) => v && k !== 'inApp').map(([k]) => ', ' + k).join('')}.</p>`);
}

function accountPage() {
  shell(`<div class="topbar"><h1>Account</h1></div>
    <div class="grid wide">
    <div class="card"><h2>Profile</h2><form id="prof">
      <div class="field"><label>Name</label><input name="name" required value="${esc(state.user.name)}"></div>
      <div class="field"><label>Mobile (for SMS / WhatsApp alerts)</label><input name="phone" inputmode="tel" value="${esc(state.user.phone || '')}"></div>
      <div class="field"><label>Email</label><input value="${esc(state.user.email)}" disabled></div>
      <div class="error" hidden></div><button class="btn primary">Save</button></form></div>
    <div class="card"><h2>Change password</h2><form id="pw">
      <div class="field"><label>Current password</label><input type="password" name="current" required autocomplete="current-password"></div>
      <div class="field"><label>New password</label><input type="password" name="next" required minlength="6" autocomplete="new-password"></div>
      <div class="error" hidden></div><button class="btn primary">Update password</button></form></div>
    <div class="card"><h2>Install the app</h2><p class="muted">Add PG Manager to your phone's home screen — it opens full-screen like a normal app.</p>
      <button class="btn" id="installBtn" ${window._installPrompt ? '' : 'hidden'}>📲 Install app</button>
      <p class="muted" id="installHint" ${window._installPrompt ? 'hidden' : ''}>On Android Chrome: menu ⋮ → <b>Add to Home screen</b>. On iPhone Safari: Share → <b>Add to Home Screen</b>.</p>
      <button class="btn" onclick="logout()">Log out</button></div>
    ${isOwner() && typeof brandingCard === 'function' ? brandingCard() : ''}</div>`);
  if (isOwner() && typeof wireBranding === 'function') wireBranding();
  const handle = (sel, fn) => $(sel).onsubmit = async (e) => {
    e.preventDefault(); const er = $(sel + ' .error'); er.hidden = true;
    try { await fn(formData(e.target), e.target); } catch (ex) { er.hidden = false; er.textContent = ex.message; }
  };
  handle('#prof', async (d) => { await api('/me', { method: 'PUT', body: d }); Object.assign(state.user, (await api('/me'))); saveSession(state.token, state.user); toast('Profile saved'); });
  handle('#pw', async (d, f) => { await api('/change-password', { body: d }); f.reset(); toast('Password updated'); });
  const ib = $('#installBtn'); if (ib) ib.onclick = async () => { window._installPrompt.prompt(); await window._installPrompt.userChoice; window._installPrompt = null; ib.hidden = true; };
}

// ---------------- rental agreement (shared by owner & guest) ----------------
function agreementHtml(t) {
  const late = t.late_fee_type === 'none' || !t.late_fee_amount ? 'No late fee is charged.'
    : t.late_fee_type === 'flat' ? `A late fee of ${inr(t.late_fee_amount)} applies if rent is unpaid ${t.grace_days} day(s) after the due date.`
      : `A late fee of ${inr(t.late_fee_amount)} per day applies from ${t.grace_days} day(s) after the due date.`;
  return `<article class="agreement">
    <h2 style="text-align:center">PAYING GUEST / LEAVE AND LICENCE AGREEMENT</h2>
    <p>This agreement is made on <b>${fmtDate(t.start_date)}</b> between <b>${esc(t.owner_name)}</b> ("Licensor"), owner/operator of
      <b>${esc(t.property_name)}</b>, ${esc(t.address)}${t.city ? ', ' + esc(t.city) : ''}, and <b>${esc(t.guest_name)}</b> ("Licensee"), ${esc(t.guest_phone || '')} ${esc(t.guest_email)}.</p>
    <ol>
      <li><b>Accommodation.</b> The Licensee is given one bed in Room ${esc(t.room_no)} (${esc(t.room_type)}) on a paying-guest basis from ${fmtDate(t.start_date)}. This is a licence to occupy and does not create a tenancy.</li>
      <li><b>Rent.</b> ${inr(t.rent)} per month, payable by day ${t.due_day} of every month. ${late}</li>
      <li><b>Security deposit.</b> ${inr(t.deposit)}, refundable at move-out after adjusting unpaid dues and the cost of any damage beyond normal wear and tear.</li>
      ${t.electricity_rate > 0 ? `<li><b>Electricity.</b> Charged by room meter at ₹${t.electricity_rate} per unit, shared equally among the room's occupants.</li>` : ''}
      <li><b>Notice period.</b> Either party shall give ${t.notice_period_days} days' notice before ending this arrangement.</li>
      <li><b>House rules.</b> The Licensee agrees to follow the rules of the property:<div class="rules">${esc(t.house_rules || 'As notified by the Licensor from time to time.')}</div></li>
      <li><b>Identity.</b> The Licensee will provide valid government ID for police verification as required by law.</li>
    </ol>
    <div class="sign">${t.agreement_accepted_at
      ? `${t.has_signature ? `<img class="sigimg" data-sig="${t.id}" alt="Signature of ${esc(t.agreement_signed_name)}">` : ''}
         ✅ Electronically signed by <b>${esc(t.agreement_signed_name)}</b> on ${fmtTime(t.agreement_accepted_at)}${t.agreement_ip ? ` from IP ${esc(t.agreement_ip)}` : ''}.`
      : '⏳ Not yet accepted by the Licensee.'}</div>
  </article>`;
}
// signature images need the login token, so they are fetched and shown as data URLs
const sigCache = {};
async function sigData(tid) {
  if (!sigCache[tid]) sigCache[tid] = fetch(`/api/agreement/${tid}/signature`, { headers: { Authorization: 'Bearer ' + state.token } })
    .then(r => (r.ok ? r.blob() : null)).then(b => b && new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(b); }));
  return sigCache[tid];
}
function loadSignatures(root = document) {
  $$('img[data-sig]', root).forEach(async (img) => { const d = await sigData(img.dataset.sig); if (d) img.src = d; else img.hidden = true; });
}
async function printAgreement(t) {
  const w = window.open('', '_blank');
  let html = agreementHtml(t);
  if (t.has_signature) { const d = await sigData(t.id); html = html.replace(`data-sig="${t.id}"`, `src="${d || ''}"`); }
  w.document.write(`<!doctype html><title>Agreement – ${esc(t.guest_name)}</title><link rel="stylesheet" href="/styles.css"><body class="print">${html}<p class="noprint"><button class="btn primary" onclick="print()">Print / Save as PDF</button></p></body>`);
  w.document.close();
}

// finger / mouse signature pad on a <canvas>
function signaturePad(canvas) {
  const ctx = canvas.getContext('2d'); let drawing = false, empty = true, last = null;
  const r0 = canvas.getBoundingClientRect(); canvas.width = r0.width * 2; canvas.height = r0.height * 2;
  ctx.scale(2, 2); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
  const pt = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointerdown', (e) => { drawing = true; last = pt(e); canvas.setPointerCapture(e.pointerId); e.preventDefault(); });
  canvas.addEventListener('pointermove', (e) => { if (!drawing) return; const p = pt(e); ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke(); last = p; empty = false; e.preventDefault(); });
  const end = () => { drawing = false; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  return {
    isEmpty: () => empty,
    clear: () => { ctx.clearRect(0, 0, canvas.width, canvas.height); empty = true; },
    // white background so the PNG prints well
    toDataURL: () => { const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(canvas, 0, 0); return c.toDataURL('image/png'); },
  };
}

// open an authenticated file (documents) in a new tab
async function openFile(url) {
  const w = window.open('', '_blank');
  const res = await fetch('/api' + url, { headers: { Authorization: 'Bearer ' + state.token } });
  if (!res.ok) { w.close(); return toast('Could not open file'); }
  w.location = URL.createObjectURL(await res.blob());
}

// ---------------- simple SVG chart: grouped bars, one axis ----------------
// series: [{ key, label, cls }] (cls maps to a CSS color token); rows: [{ label, [key]: number }]
function barChart(rows, series, { height = 220, fmt = inr } = {}) {
  const W = 640, H = height, padL = 56, padB = 24, padT = 10, padR = 6;
  const max = Math.max(1, ...rows.flatMap(r => series.map(s => r[s.key])));
  // round tick step: 1, 2 or 5 × 10^n, giving at most 6 gridlines
  const mag = Math.pow(10, Math.floor(Math.log10(max)));
  const stepV = [1, 2, 5, 10].map(f => f * mag).find(s => max / s <= 5) || mag * 10;
  const nice = Math.ceil(max / stepV) * stepV;
  const ticks = Array.from({ length: nice / stepV + 1 }, (_, i) => i * stepV);
  const groupW = (W - padL - padR) / rows.length, gap = 2, barW = Math.min(28, (groupW * .7 - gap * (series.length - 1)) / series.length);
  const y = (v) => padT + (H - padT - padB) * (1 - v / nice);
  const short = (v) => v >= 100000 ? '₹' + (v / 100000).toFixed(v % 100000 ? 1 : 0) + 'L' : v >= 1000 ? '₹' + Math.round(v / 1000) + 'k' : '₹' + v;
  let bars = '';
  rows.forEach((r, i) => {
    const gx = padL + groupW * i + (groupW - (barW * series.length + gap * (series.length - 1))) / 2;
    series.forEach((s, j) => {
      const v = Math.max(0, r[s.key]), x = gx + j * (barW + gap), top = y(v), h = Math.max(0, y(0) - top), rr = Math.min(4, h, barW / 2);
      // rounded top corners, square at the baseline
      const d = h > 0 ? `M${x},${y(0)} V${top + rr} Q${x},${top} ${x + rr},${top} H${x + barW - rr} Q${x + barW},${top} ${x + barW},${top + rr} V${y(0)} Z` : '';
      bars += `<path class="bar ${s.cls}" d="${d}"/><rect class="hit" x="${x - gap / 2}" y="${padT}" width="${barW + gap}" height="${H - padT - padB}" data-tip="${esc(r.label)} · ${esc(s.label)}: ${esc(fmt(r[s.key]))}"/>`;
    });
  });
  return `<div class="chart"><div class="legend">${series.map(s => `<span><i class="sw ${s.cls}"></i>${esc(s.label)}</span>`).join('')}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map(s => s.label).join(' and '))} by month">
      ${ticks.map(t => `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${padL - 6}" y="${y(t) + 4}" text-anchor="end">${short(t)}</text>`).join('')}
      ${rows.map((r, i) => `<text class="axis" x="${padL + groupW * (i + .5)}" y="${H - 6}" text-anchor="middle">${esc(r.label)}</text>`).join('')}
      ${bars}</svg><div class="tip" hidden></div></div>`;
}
function wireCharts() {
  $$('.chart').forEach(c => {
    const tip = $('.tip', c);
    $$('.hit', c).forEach(h => {
      h.onmouseenter = h.onclick = (e) => {
        tip.textContent = h.dataset.tip; tip.hidden = false;
        const b = c.getBoundingClientRect(), r = h.getBoundingClientRect();
        tip.style.left = Math.min(b.width - tip.offsetWidth - 4, Math.max(4, r.left - b.left + r.width / 2 - tip.offsetWidth / 2)) + 'px';
        tip.style.top = '28px';
        $$('.hit.on', c).forEach(x => x.classList.remove('on')); h.classList.add('on');
      };
      h.onmouseleave = () => { tip.hidden = true; h.classList.remove('on'); };
    });
  });
}

// ---------------- router ----------------
async function render() {
  const lm = (location.hash.slice(1) || '').match(/^\/listing\/([a-z0-9-]+)/);
  if (lm) return publicListing(lm[1]);
  if (!state.token) return authPage();
  const role = appRole();
  applyBrand();
  const route = (location.hash.slice(1) || '/').split('?')[0];
  toggleDrawer(false);
  try {
    if (route === '/notifications') return await notificationsPage();
    if (route === '/account') return accountPage();
    for (const [pattern, fn] of Object.entries(ROUTES[role])) {
      const m = route.match(new RegExp('^' + pattern + '$'));
      if (m) return await fn(...m.slice(1));
    }
    await ROUTES[role]['/']();
  } catch (e) { if (state.token) shell(`<div class="card error">${esc(e.message)}</div>`); }
}

async function boot() {
  try { state.config = await api('/config'); } catch {}
  if (state.token) { try { const me = await api('/me'); state.user = { ...state.user, ...me }; } catch {} refreshUnread(); }
  window.addEventListener('hashchange', () => { render(); refreshUnread(); });
  render();
}

// ---------------- PWA ----------------
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window._installPrompt = e; });
