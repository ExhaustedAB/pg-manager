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
  loading(+1);
  try { return await apiCall(path, opts); } finally { loading(-1); }
}
async function apiCall(path, opts) {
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

function toast(msg, kind = 'ok') {
  const t = $('#toast');
  t.className = 'toast-' + kind;
  t.innerHTML = icon(kind === 'error' ? 'alert' : kind === 'info' ? 'info' : 'checkcircle') + `<span>${esc(msg)}</span>`;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), kind === 'error' ? 4500 : 2800);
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
const empty = (msg, ic = 'inbox') => `<div class="empty"><span class="empty-ic">${icon(ic)}</span><div>${msg}</div></div>`;

// modal(title, html, { submit, onSubmit, wide, noFooter }) — onSubmit gets form data; throw to show an error
function modal(title, bodyHtml, { submit = 'Save', onSubmit, wide = false, noFooter = false } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="overlay"><form class="modal ${wide ? 'wide' : ''}" novalidate-off><div class="modal-head"><h2>${esc(title)}</h2>
    <button type="button" class="icon-btn" data-close aria-label="Close">${icon('x')}</button></div>${bodyHtml}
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
function clearSession() {
  state.token = null; state.user = null;
  try { localStorage.removeItem('pg_token'); localStorage.removeItem('pg_user'); } catch {}
}
function logout() {
  if (state.token) fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + state.token } }).catch(() => {});
  clearSession();
  history.replaceState(null, '', location.pathname); render();
}

function authPage(mode = 'login') {
  const demo = state.config.demo && mode === 'login';
  const login = mode === 'login';
  $('#app').innerHTML = `<div class="auth">
    <section class="auth-side">
      <div class="auth-brand">${logoMark()}<span>Sparoo</span></div>
      <div class="auth-copy">
        <h1>PG life, <em>sorted.</em></h1>
        <p>Rent, rooms, food and residents — handled for you, your staff and every guest, in one app.</p>
      </div>
      <div class="receipt-card" aria-hidden="true">
        <div class="rc-head"><span>Sunrise PG · Room 101</span><span class="badge ok">Paid</span></div>
        <div class="rc-line"><span>Rent, December</span><span>₹8,500</span></div>
        <div class="rc-line"><span>Electricity, 50 units</span><span>₹450</span></div>
        <div class="rc-line rc-total"><span>Total</span><span>₹8,950</span></div>
        <div class="rc-foot">UPI · 4 Dec · receipt sent to guest</div>
      </div>
      <p class="auth-foot">For PG owners, their staff and their guests.</p>
    </section>
    <section class="auth-main"><div class="auth-panel">
      <div class="auth-brand mobile-only">${logoMark()}<span>Sparoo</span></div>
      <h2>${login ? 'Log in' : 'Create an owner account'}</h2>
      <p class="muted">${login ? 'Owners, staff and guests all log in here.' : 'Set up your PG in a few minutes. Guests get their login from you.'}</p>
      <form id="authform">
        ${login ? '' : `<div class="field"><label for="f-name">Full name</label><input id="f-name" name="name" required autocomplete="name"></div>
          <div class="field"><label for="f-phone">Mobile number</label><input id="f-phone" name="phone" inputmode="tel" autocomplete="tel"></div>`}
        <div class="field"><label for="f-email">Email</label><input id="f-email" name="email" type="email" required autocomplete="email"></div>
        <div class="field"><label for="f-pw">Password</label><div class="pw"><input id="f-pw" name="password" type="password" required minlength="6" autocomplete="${login ? 'current-password' : 'new-password'}">
          <button type="button" class="icon-btn" id="pwtoggle" aria-label="Show password">${icon('eye')}</button></div></div>
        ${login ? '<p class="forgot-row"><button type="button" class="linkish" id="forgotBtn">Forgot password?</button></p>' : ''}
        <div class="error" hidden></div>
        <button class="btn primary block lg">${login ? 'Log in' : 'Create account'}</button>
      </form>
      <p class="auth-switch">${login ? 'New PG owner?' : 'Already have an account?'} <button type="button" class="linkish" data-mode="${login ? 'register' : 'login'}">${login ? 'Create an account' : 'Log in'}</button></p>
      ${demo ? `<div class="demo"><span class="muted">Try the demo:</span> <button type="button" class="linkish" data-demo="owner@demo.com|owner123">as owner</button> · <button type="button" class="linkish" data-demo="guest@demo.com|guest123">as guest</button></div>` : ''}
    </div></section>
  </div>`;
  $$('[data-mode]').forEach(b => b.onclick = () => authPage(b.dataset.mode));
  if ($('#forgotBtn')) $('#forgotBtn').onclick = () => forgotPage($('#f-email').value);
  $('#pwtoggle').onclick = () => { const i = $('#f-pw'); const show = i.type === 'password'; i.type = show ? 'text' : 'password'; $('#pwtoggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password'); };
  $$('[data-demo]').forEach(b => b.onclick = () => { const [e, p] = b.dataset.demo.split('|'); $('#f-email').value = e; $('#f-pw').value = p; $('#authform').requestSubmit(); });
  $('#authform').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#authform button.primary'); btn.disabled = true;
    const d = formData(e.target), err = $('.error');
    try {
      if (mode === 'register') await api('/register', { body: d });
      const r = await api('/login', { body: { email: d.email, password: d.password } });
      saveSession(r.token, r.user); try { Object.assign(state.user, await api('/me')); saveSession(state.token, state.user); } catch {} history.replaceState(null, '', location.pathname + '#/'); render();
    } catch (ex) { err.hidden = false; err.textContent = ex.message; btn.disabled = false; }
  };
}

// ---------------- forgot / reset password ----------------
function authShell(inner) {
  $('#app').innerHTML = `<div class="auth"><section class="auth-main" style="grid-column:1/-1"><div class="auth-panel">
    <div class="auth-brand">${logoMark()}<span>Sparoo</span></div>${inner}</div></section></div>`;
}
function forgotPage(prefill = '') {
  const emailOn = !!state.config.channels?.email, support = state.config.support;
  authShell(`<h2>Forgot your password?</h2>
    <p class="muted"><b>Guests and staff:</b> ask your PG owner — they can set a new password for you from the app in one tap.</p>
    ${emailOn ? `<p class="muted"><b>Owners:</b> enter your email and we'll send you a link to choose a new password.</p>
    <form id="fform"><div class="field"><label for="f-email">Email</label><input id="f-email" name="email" type="email" required autocomplete="email" value="${esc(prefill)}"></div>
      <div class="error" hidden></div><button class="btn primary block lg">Send reset link</button></form>`
    : `<p class="muted"><b>Owners:</b> email reset isn't switched on for this site yet.${support ? ` Contact support: <b>${esc(support)}</b>.` : ' Contact the Sparoo team to reset it.'}</p>`}
    <p class="auth-switch"><button type="button" class="linkish" id="backLogin">← Back to log in</button></p>`);
  $('#backLogin').onclick = () => authPage();
  const f = $('#fform');
  if (f) f.onsubmit = async (e) => {
    e.preventDefault(); const btn = $('#fform button'); btn.disabled = true; const err = $('.error'); err.hidden = true;
    const email = formData(f).email || '';
    try {
      await api('/forgot', { body: { email } });
      authShell(`<h2>Check your email</h2><p class="muted">If <b>${esc(email)}</b> has a Sparoo account, a reset link is on its way. It works for 30 minutes. Check your spam folder too.</p>
        <p class="auth-switch"><button type="button" class="linkish" id="backLogin">← Back to log in</button></p>`);
      $('#backLogin').onclick = () => authPage();
    } catch (ex) { err.hidden = false; err.textContent = ex.message; btn.disabled = false; }
  };
}
function resetPage(token) {
  authShell(`<h2>Choose a new password</h2>
    <form id="rform"><div class="field"><label for="r-pw">New password</label><input id="r-pw" name="password" type="password" required minlength="6" autocomplete="new-password"></div>
      <div class="field"><label for="r-pw2">Type it again</label><input id="r-pw2" name="password2" type="password" required minlength="6" autocomplete="new-password"></div>
      <div class="error" hidden></div><button class="btn primary block lg">Save new password</button></form>`);
  $('#rform').onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target), err = $('.error'); err.hidden = true;
    if (d.password !== d.password2) { err.hidden = false; err.textContent = 'The two passwords don’t match'; return; }
    try {
      await api('/reset', { body: { token, password: d.password } });
      history.replaceState(null, '', location.pathname); authPage(); toast('Password changed — log in with your new password');
    } catch (ex) { err.hidden = false; err.textContent = ex.message; }
  };
}

// ---------------- shell ----------------
const NAV = { owner: [], guest: [] };   // filled by owner.js / guest.js: [hash, label, section]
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
  document.title = b?.brand_name || 'Sparoo';
}
const logoMark = () => `<svg class="logo logo-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="10" fill="var(--accent)"/><path d="M10 26V13a6 6 0 0 1 12 0v13" fill="none" stroke="#1B1546" stroke-width="2.8" stroke-linejoin="round"/><circle cx="18.6" cy="19.6" r="1.6" fill="#1B1546"/></svg>`;
const brandBlock = (logoOnly) => {
  const b = state.user.brand;
  const logo = b?.has_logo ? `<img class="logo" src="/api/public/logo/${b.owner_id}" alt="">` : logoMark();
  return logoOnly ? logo : `${logo}<span>${esc(b?.brand_name || 'Sparoo')}</span>`;
};

const NAV_ICON = {
  owner: { '#/': 'home', '#/properties': 'building', '#/guests': 'users', '#/leads': 'target', '#/rent': 'wallet', '#/complaints': 'wrench', '#/tasks': 'check',
    '#/documents': 'file', '#/gate': 'door', '#/food': 'utensils', '#/staff': 'briefcase', '#/expenses': 'receipt', '#/reports': 'chart', '#/notices': 'megaphone', '#/account': 'settings' },
  guest: { '#/': 'home', '#/rent': 'wallet', '#/food': 'utensils', '#/complaints': 'wrench', '#/leave': 'luggage', '#/visitors': 'door', '#/documents': 'file',
    '#/feedback': 'star', '#/notices': 'megaphone', '#/account': 'settings' },
};
const NAV_GROUPS = { owner: [['', ['#/']], ['Tenants', ['#/guests', '#/documents', '#/notices']], ['Sales', ['#/leads', '#/properties']],
  ['Finance', ['#/rent', '#/expenses', '#/reports']], ['Operations', ['#/complaints', '#/tasks', '#/gate', '#/food', '#/staff']]] };
const TABS = { owner: ['#/', '#/guests', '#/rent', '#/tasks', '#/gate', '#/complaints'], guest: ['#/', '#/rent', '#/food', '#/complaints'] };

function shell(content, { title } = {}) {
  const role = state.user.role, ar = appRole(), nav = NAV[ar].filter(n => can(n[2]));
  const route = (location.hash.split('?')[0] || '#/').replace(/^#?$/, '#/');
  const cur = route === '#/notifications' ? route : nav.slice().reverse().find(([h]) => h === '#/' ? route === '#/' : route.startsWith(h))?.[0];
  const curLabel = title || nav.find(([h]) => h === cur)?.[1] || (route === '#/notifications' ? 'Notifications' : '');
  const link = ([h, l]) => `<a href="${h}" class="${h === cur ? 'active' : ''}" ${h === cur ? 'aria-current="page"' : ''}>${icon(NAV_ICON[ar][h] || 'dot')}<span>${l}</span></a>`;
  const byHash = Object.fromEntries(nav.map(n => [n[0], n]));
  const groups = NAV_GROUPS[ar]
    ? NAV_GROUPS[ar].map(([g, hs]) => { const items = hs.filter(h => byHash[h]); return items.length ? `${g ? `<div class="nav-group">${g}</div>` : ''}${items.map(h => link(byHash[h])).join('')}` : ''; }).join('')
    : nav.filter(n => n[0] !== '#/account').map(link).join('');
  const tabs = TABS[ar].filter(h => byHash[h]).slice(0, 4);
  const bell = `${icon('bell')}${unread ? `<span class="dot">${unread > 9 ? '9+' : unread}</span>` : ''}`;
  $('#app').innerHTML = `<div class="shell">
    <header class="mobilebar"><span class="mb-brand">${brandBlock(true)}</span><b>${esc(curLabel)}</b>
      <a class="icon-btn bell" href="#/notifications" aria-label="Notifications${unread ? ` (${unread} unread)` : ''}">${bell}</a></header>
    <div class="scrim" onclick="toggleDrawer(false)"></div>
    <aside class="side" aria-label="Main menu">
      <div class="brand">${brandBlock()}<small>${role === 'owner' ? 'Owner' : role === 'staff' ? 'Team' : 'Guest'} · ${esc(state.user.name)}</small></div>
      <nav class="nav">${groups}</nav>
      <div class="spacer"></div>
      <nav class="nav nav-foot">
        <a href="#/notifications" class="${route === '#/notifications' ? 'active' : ''}">${icon('bell')}<span>Notifications</span>${unread ? `<span class="count">${unread}</span>` : ''}</a>
        ${byHash['#/account'] ? link(byHash['#/account']) : ''}
        <a href="#" onclick="logout(); return false">${icon('logout')}<span>Log out</span></a></nav>
    </aside>
    <main class="main" tabindex="-1">${content}</main>
    <nav class="tabbar" aria-label="Quick menu">${tabs.map(h => `<a href="${h}" class="${h === cur ? 'active' : ''}" ${h === cur ? 'aria-current="page"' : ''}>${icon(NAV_ICON[ar][h])}<span>${esc(byHash[h][1].replace(' & bills', '').replace('Dashboard', 'Home').replace('My stay', 'Home').replace('Gate & attendance', 'Gate'))}</span></a>`).join('')}
      <button type="button" onclick="toggleDrawer(true)">${icon('menu')}<span>More</span></button></nav></div>`;
  enhance($('.main'));
}
function toggleDrawer(open) { $('.shell')?.classList.toggle('drawer-open', open); }

async function refreshUnread() {
  if (!state.token) return;
  try {
    const n = (await api('/notifications')).unread;
    if (n !== unread) { unread = n; const d = $('.bell'); if (d) d.innerHTML = icon('bell') + (n ? `<span class="dot">${n > 9 ? '9+' : n}</span>` : ''); }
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
    <div class="card"><h2>Install the app</h2><p class="muted">Add Sparoo to your phone's home screen — it opens full-screen like a normal app.</p>
      <button class="btn" id="installBtn" ${window._installPrompt ? '' : 'hidden'}>${icon('download')} Install app</button>
      <p class="muted" id="installHint" ${window._installPrompt ? 'hidden' : ''}>On Android Chrome: menu ⋮ → <b>Add to Home screen</b>. On iPhone Safari: Share → <b>Add to Home Screen</b>.</p>
      <button class="btn" onclick="logout()">Log out</button></div>
    ${isOwner() && typeof brandingCard === 'function' ? brandingCard() : ''}</div>`);
  if (isOwner() && typeof wireBranding === 'function') wireBranding();
  const handle = (sel, fn) => $(sel).onsubmit = async (e) => {
    e.preventDefault(); const er = $(sel + ' .error'); er.hidden = true;
    try { await fn(formData(e.target), e.target); } catch (ex) { er.hidden = false; er.textContent = ex.message; }
  };
  handle('#prof', async (d) => { await api('/me', { method: 'PUT', body: d }); Object.assign(state.user, (await api('/me'))); saveSession(state.token, state.user); toast('Profile saved'); });
  handle('#pw', async (d, f) => { await api('/change-password', { body: d }); f.reset(); toast('Password updated — other devices were logged out'); });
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
         Electronically signed by <b>${esc(t.agreement_signed_name)}</b> on ${fmtTime(t.agreement_accepted_at)}${t.agreement_ip ? ` from IP ${esc(t.agreement_ip)}` : ''}.`
      : 'Not yet signed by the Licensee.'}</div>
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
  const rm = location.hash.match(/^#\/reset\?token=([a-f0-9]{64})$/);
  if (rm) { if (state.token) clearSession(); return resetPage(rm[1]); }
  if (!state.token) return authPage();
  const role = appRole();
  applyBrand();
  const route = (location.hash.slice(1) || '/').split('?')[0];
  toggleDrawer(false);
  const slow = setTimeout(() => { const m = $('.main'); if (m) m.innerHTML = skeleton(); }, 180);
  try {
    if (route === '/notifications') return await notificationsPage();
    if (route === '/account') return accountPage();
    for (const [pattern, fn] of Object.entries(ROUTES[role])) {
      const m = route.match(new RegExp('^' + pattern + '$'));
      if (m) return await fn(...m.slice(1));
    }
    await ROUTES[role]['/']();
  } catch (e) { if (state.token) shell(`<div class="card error-card">${icon('alert')}<div><b>Couldn't load this page</b><div class="muted">${esc(e.message)}</div>
    <button class="btn sm" onclick="render()">Try again</button></div></div>`); }
  finally { clearTimeout(slow); }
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

// ================= UI kit: icons, loading, dialogs, responsive tables, filters =================
// 24×24 stroke icons (drawn for this app; consistent on every phone, unlike emoji)
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  building: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10.5 21v-3h3v3"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.8a3.2 3.2 0 0 1 0 6.3M18 14.2c1.9.7 3 2.8 3 5.8"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
  wallet: '<path d="M4 7.5V18a2 2 0 0 0 2 2h14V9H6a2 2 0 0 1-2-2 2 2 0 0 1 2-2h12v4"/><circle cx="16.5" cy="14.5" r="1.2"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.3 5.3L3.5 17.5l3 3 5.9-5.9a4 4 0 0 0 5.3-5.3l-2.6 2.6-2.3-.6-.6-2.3z"/>',
  check: '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="m8 12.2 2.8 2.8L16.2 9"/>',
  file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  door: '<path d="M6 21V4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21M3.5 21h17"/><circle cx="14.5" cy="12.5" r=".9"/>',
  utensils: '<path d="M7 3v18M4.5 3v5a2.5 2.5 0 0 0 5 0V3M17.5 21V3c-2 .8-3.5 3-3.5 6v4.5h3.5"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18"/>',
  receipt: '<path d="M5.5 3h13v18l-2.6-1.6L13.3 21 10.7 19.4 8.1 21 5.5 19.4z"/><path d="M9 8h6M9 11.5h6M9 15h3.5"/>',
  chart: '<path d="M3.5 3.5V20.5h17"/><path d="m7.5 15 3.8-4.2 3 2.7 4.7-5.5"/>',
  megaphone: '<path d="M4 10.5v3a1 1 0 0 0 1 1h2.2l5.3 4V5.5L7.2 9.5H5a1 1 0 0 0-1 1z"/><path d="M16 9.2a3.5 3.5 0 0 1 0 5.6M18.6 6.5a7.2 7.2 0 0 1 0 11"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M2.8 12h2.4M18.8 12h2.4M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  bell: '<path d="M6.2 9a5.8 5.8 0 0 1 11.6 0c0 6.4 2.7 8.2 2.7 8.2H3.5S6.2 15.4 6.2 9"/><path d="M10 20.5a2.1 2.1 0 0 0 4 0"/>',
  logout: '<path d="M9.5 20.5H5.5a1.5 1.5 0 0 1-1.5-1.5V5a1.5 1.5 0 0 1 1.5-1.5h4M16 16.5 20.5 12 16 7.5M20.5 12H9.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20.5 20.5-4.7-4.7"/>',
  menu: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/>',
  luggage: '<rect x="6" y="7.5" width="12" height="12.5" rx="2"/><path d="M9.5 7.5V4.5h5v3M10 11v5.5M14 11v5.5M8.5 20v1M15.5 20v1"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  inbox: '<path d="M3.5 13.5 6 5.5h12l2.5 8v5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.2v.3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.8v.3"/>',
  checkcircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.7 2.7L16 9.6"/>',
  bolt: '<path d="M13 2.5 4.5 13.5h6.5L10 21.5l8.5-11H12z"/>',
  dot: '<circle cx="12" cy="12" r="2"/>',
  phone: '<path d="M6.5 3.5h3l1.5 4.5-2 1.3a11 11 0 0 0 5.7 5.7l1.3-2 4.5 1.5v3a2 2 0 0 1-2 2A16.5 16.5 0 0 1 4.5 5.5a2 2 0 0 1 2-2z"/>',
  chat: '<path d="M20.5 12a8.5 8.5 0 0 1-12.4 7.5L3.5 20.5l1.1-4.3A8.5 8.5 0 1 1 20.5 12z"/>',
  edit: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m14.5 7.5 3 3"/>',
  refresh: '<path d="M20 11.5A8 8 0 0 0 5.6 7M4 4v4h4M4 12.5A8 8 0 0 0 18.4 17M20 20v-4h-4"/>',
  swap: '<path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5"/>',
  camera: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2.5h6L16.5 7h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z"/>',
  download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
};
const icon = (n) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[n] || ICONS.dot}</svg>`;

// thin loading bar at the top while any request is running
let inflight = 0;
function loading(delta) {
  inflight = Math.max(0, inflight + delta);
  let bar = $('#loadbar');
  if (!bar) { bar = document.createElement('div'); bar.id = 'loadbar'; document.body.appendChild(bar); }
  clearTimeout(bar._t);
  if (inflight) bar._t = setTimeout(() => bar.classList.add('on'), 120);
  else bar.classList.remove('on');
}
const skeleton = () => `<div class="sk sk-title"></div><div class="grid">${'<div class="card sk-card"><div class="sk"></div><div class="sk sk-big"></div></div>'.repeat(4)}</div>
  <div class="card">${'<div class="sk sk-line"></div>'.repeat(5)}</div>`;

// styled replacements for confirm() / prompt(): await confirmBox('Delete?') → true/false
function confirmBox(message, { ok = 'OK', danger = false, title = 'Are you sure?' } = {}) {
  return new Promise((resolve) => {
    const root = $('#dialog-root') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'dialog-root' }));
    root.innerHTML = `<div class="overlay dlg"><div class="modal small-modal" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t"><h2 id="dlg-t">${esc(title)}</h2>
      <p>${esc(message)}</p><div class="actions"><button type="button" class="btn" data-v="0">Cancel</button><button type="button" class="btn ${danger ? 'danger-solid' : 'primary'}" data-v="1">${esc(ok)}</button></div></div></div>`;
    const done = (v) => { root.innerHTML = ''; document.removeEventListener('keydown', key); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') done(false); };
    document.addEventListener('keydown', key);
    $$('[data-v]', root).forEach(b => b.onclick = () => done(b.dataset.v === '1'));
    $('.overlay', root).onmousedown = (e) => { if (e.target.classList.contains('overlay')) done(false); };
    $('[data-v="1"]', root).focus();
  });
}
function promptBox(title, label, value = '', { ok = 'OK' } = {}) {
  return new Promise((resolve) => {
    const root = $('#dialog-root') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'dialog-root' }));
    root.innerHTML = `<div class="overlay dlg"><form class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="dlg-t"><h2 id="dlg-t">${esc(title)}</h2>
      <div class="field"><label for="dlg-in">${esc(label)}</label><input id="dlg-in" value="${esc(value)}"></div>
      <div class="actions"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">${esc(ok)}</button></div></form></div>`;
    const done = (v) => { root.innerHTML = ''; resolve(v); };
    $('[data-cancel]', root).onclick = () => done(null);
    $('form', root).onsubmit = (e) => { e.preventDefault(); done($('#dlg-in').value); };
    $('#dlg-in').addEventListener('keydown', (e) => { if (e.key === 'Escape') done(null); });
    $('#dlg-in').select();
  });
}

// search box: <input data-filter=".row-selector"> hides non-matching rows inside the main area
const filterBox = (placeholder, selector) => `<label class="search">${icon('search')}<input type="search" placeholder="${esc(placeholder)}" data-filter="${esc(selector)}" aria-label="${esc(placeholder)}"></label>`;

// after each page renders: tables become cards on phones, filter boxes start working
function enhance(root) {
  $$('.table-wrap > table:not(.menu):not(.calc)', root).forEach(t => {
    t.classList.add('rtable');
    const heads = $$('thead th', t).map(th => th.textContent.trim());
    $$('tbody tr', t).forEach(tr => [...tr.children].forEach((td, i) => {
      if (heads[i] && !td.dataset.label) td.dataset.label = heads[i];
      if (!td.querySelector(':scope > .cell') && td.childNodes.length) { const w = document.createElement('div'); w.className = 'cell'; w.append(...td.childNodes); td.append(w); }
    }));
  });
  $$('input[data-filter]', root).forEach(inp => {
    inp.oninput = () => {
      const q = inp.value.trim().toLowerCase();
      let shown = 0;
      $$(inp.dataset.filter, root).forEach(el => { const ok = !q || el.textContent.toLowerCase().includes(q); el.hidden = !ok; shown += ok; });
      let none = $('.filter-none', root);
      if (!shown && q) { if (!none) { none = document.createElement('div'); none.className = 'filter-none muted'; inp.closest('.card, .toolbar')?.after(none); } none.textContent = `Nothing matches “${inp.value}”.`; }
      else none?.remove();
    };
  });
}
