// Public property listing page (no login): /#/listing/<slug>
async function publicListing(slug) {
  let p;
  try { const r = await fetch('/api/public/listing/' + slug); p = await r.json(); if (!r.ok) throw new Error(p.error); }
  catch (e) { $('#app').innerHTML = `<div class="auth"><div class="card">${empty(esc(e.message || 'Listing not found'))}</div></div>`; return; }
  if (p.brand_color) document.documentElement.style.setProperty('--primary', p.brand_color);
  document.title = `${p.name} – ${p.city || 'PG'}`;
  const brand = p.brand_name || p.owner_name;
  const amen = (p.amenities || '').split(/[,\n]/).map(a => a.trim()).filter(Boolean);
  const gender = { boys: 'For boys', girls: 'For girls', 'co-living': 'Co-living' }[p.gender];
  const from = p.rooms.length ? Math.min(...p.rooms.map(r => r.rent)) : 0;
  const sharing = (r) => (r.capacity === 1 ? 'Single' : r.capacity + '-sharing');
  const wa = p.contact_phone ? `https://wa.me/91${p.contact_phone.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(`Hi, I'm interested in ${p.name}. Is a bed available?`)}` : '';
  $('#app').innerHTML = `<div class="listing">
    <header class="lhead">${p.has_logo ? `<img class="logo" src="/api/public/logo/${p.owner_id}" alt="">` : logoMark()} <b>${esc(brand)}</b></header>
    ${p.photos.length ? `<div class="gallery">${p.photos.map(id => `<img src="/api/public/photos/${id}" alt="Photo of ${esc(p.name)}" loading="lazy">`).join('')}</div>` : ''}
    <div class="lbody">
      <div class="lmain">
        <h1>${esc(p.name)}</h1>
        <div class="muted">${esc(p.address)}${p.city ? ', ' + esc(p.city) : ''}</div>
        <div class="row" style="margin:.75rem 0">${gender ? `<span class="badge info">${gender}</span>` : ''}${from ? `<span class="badge ok">From ${inr(from)}/month</span>` : ''}</div>
        ${p.description ? `<p class="pre">${esc(p.description)}</p>` : ''}
        ${amen.length ? `<h2>Amenities</h2><div class="chips">${amen.map(a => `<span class="chip">${esc(a)}</span>`).join('')}</div>` : ''}
        <h2>Rooms & rent</h2>
        ${p.rooms.length ? `<div class="table-wrap"><table><thead><tr><th>Room</th><th>Sharing</th><th>Rent / bed</th><th>Availability</th></tr></thead><tbody>
          ${p.rooms.map(r => `<tr><td>${esc(r.room_type)}</td><td>${sharing(r)}</td><td><b>${inr(r.rent)}</b></td>
            <td>${r.vacant_beds > 0 ? `<span class="badge ok">${r.vacant_beds} bed${r.vacant_beds > 1 ? 's' : ''} free</span>` : '<span class="badge info">Full</span>'}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Contact us for availability.</p>'}
        ${p.house_rules ? `<details><summary>House rules</summary><div class="pre">${esc(p.house_rules)}</div></details>` : ''}
      </div>
      <form class="card enquiry" id="enq"><h2>Book a visit / enquire</h2>
        <div class="field"><label>Your name</label><input name="name" required autocomplete="name"></div>
        <div class="field"><label>Mobile number</label><input name="phone" required inputmode="tel" autocomplete="tel"></div>
        <div class="field"><label>Email (optional)</label><input name="email" type="email" autocomplete="email"></div>
        <div class="two"><div class="field"><label>Room preference</label><select name="room_pref"><option value="">Any</option>${[...new Set(p.rooms.map(r => `${sharing(r)} ${r.room_type}`))].map(o => `<option>${esc(o)}</option>`).join('')}</select></div>
          <div class="field"><label>Moving in from</label><input name="move_in_date" type="date" min="${today()}"></div></div>
        <div class="field"><label>Message (optional)</label><textarea name="message" rows="3"></textarea></div>
        <input name="website" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
        <div class="error" hidden></div>
        <button class="btn primary block">Send enquiry</button>
        ${p.contact_phone ? `<div class="row" style="margin-top:.75rem"><a class="btn" href="tel:${esc(p.contact_phone)}">${icon('phone')} Call</a><a class="btn" target="_blank" rel="noopener" href="${esc(wa)}">${icon('chat')} WhatsApp</a></div>` : ''}
      </form>
    </div>
    <footer class="muted small lfoot">Managed with PG Manager</footer></div>`;
  $('#enq').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, err = $('.error', f);
    try {
      const r = await fetch(`/api/public/listing/${slug}/enquiry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(formData(f)) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      f.innerHTML = `<h2>Thank you</h2><p>${esc(brand)} will contact you soon.</p>`;
    } catch (ex) { err.hidden = false; err.textContent = ex.message; }
  };
}
