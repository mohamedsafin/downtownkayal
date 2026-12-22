import { $, $$, esc, money, toast, enablePush, pushSupported } from '/common.js';
import { kotHTML, billHTML, printReceipt } from '/receipt.js';

let store = null; // shop details for printed bills
async function getStore() { store ??= (await fetch('/api/menu').then((r) => r.json())).store; return store; }
async function printOrder(o, kind) {
  const s = await getStore();
  printReceipt(kind === 'kot' ? kotHTML(o, s) : billHTML(o, s));
}
const autoKot = () => localStorage.getItem('dt_autokot') === '1';

const orders = new Map(); // id -> order (active ones)
let settings = {};
let soundOn = localStorage.getItem('dt_sound') !== '0';
let audio, es, ringTimer, tickTimer;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error('Please log in'); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// ---------------- auth ----------------
function showLogin() {
  es?.close(); clearInterval(ringTimer); clearInterval(tickTimer);
  $('#app').hidden = true; $('#login').hidden = false; $('#pw').focus();
}
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('/api/admin/login', { body: { password: $('#pw').value } });
    $('#pw').value = '';
    unlockAudio(); // the login click counts as a user gesture
    start();
  } catch (err) { $('#loginErr').textContent = err.message; }
});
$('#logoutBtn').addEventListener('click', async () => { await api('/api/admin/logout', { body: {} }).catch(() => {}); showLogin(); });

// ---------------- sound ----------------
function unlockAudio() {
  try { audio ??= new AudioContext(); audio.resume(); } catch {}
  $('#soundBanner').hidden = true;
}
function chime() {
  if (!soundOn || !audio || audio.state !== 'running') return;
  const t = audio.currentTime;
  [[880, 0], [1175, .16], [1568, .32]].forEach(([f, d]) => {
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = 'triangle'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + d);
    g.gain.exponentialRampToValueAtTime(0.5, t + d + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.5);
    o.connect(g).connect(audio.destination); o.start(t + d); o.stop(t + d + 0.55);
  });
}
function syncSoundBtn() {
  $('#soundBtn').classList.toggle('off', !soundOn);
  $('#soundBtn').innerHTML = soundOn ? '🔔<span class="sm-hide"> Sound on</span>' : '🔕<span class="sm-hide"> Sound off</span>';
}
$('#soundBtn').addEventListener('click', () => {
  soundOn = !soundOn; localStorage.setItem('dt_sound', soundOn ? '1' : '0');
  unlockAudio(); syncSoundBtn(); if (soundOn) chime();
});
$('#soundBanner').addEventListener('click', () => { unlockAudio(); chime(); });

// ---------------- live orders ----------------
const ago = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`; };
const typeName = { delivery: '🛵 Delivery', takeaway: '🛍️ Takeaway', dinein: '🍽️ Dine-in' };

function payBox(o) {
  const paid = o.payment_status === 'paid';
  if (paid) return `<div class="o-paybox ok"><span>✓ ${{ upi: 'Paid by UPI', online: 'Paid online', cash: 'Paid' }[o.payment_method]}</span><b>${money(o.total)}</b></div>`;
  if (o.payment_method === 'upi') return `<div class="o-paybox check">
      <div><small>Check your UPI app for</small><b>${money(o.total)}</b>
        <div class="utr">Transaction ID <code>${esc(o.upi_ref || '—')}</code></div></div>
      <button class="btn btn-green" data-act="paid">✓ Payment received</button></div>`;
  return `<div class="o-paybox cash"><div><small>${o.type === 'delivery' ? 'Collect cash on delivery' : 'Collect at the counter'}</small><b>${money(o.total)}</b></div>
      <button class="btn btn-outline" data-act="paid">Mark paid</button></div>`;
}

function card(o, fresh) {
  const late = o.status !== 'ready' && Date.now() - o.created_at > 20 * 60000;
  const actions = {
    new: `<button class="btn btn-primary grow" data-act="preparing">Accept order</button><button class="btn btn-danger-ghost" data-act="cancelled">Reject</button>`,
    preparing: `<button class="btn btn-dark grow" data-act="ready">Food is ready</button>`,
    ready: o.type === 'delivery' ? `<button class="btn btn-dark grow" data-act="out_for_delivery">Send for delivery</button>`
      : `<button class="btn btn-green grow" data-act="completed">${o.type === 'dinein' ? 'Served to table' : 'Customer picked up'}</button>`,
    out_for_delivery: `<button class="btn btn-green grow" data-act="completed">Delivered</button>`,
  }[o.status] || '';
  const where = o.type === 'dinein' ? `Table ${esc(o.table_no)}` : typeName[o.type].replace(/^\S+\s/, '');
  return `<article class="ocard ${fresh ? 'fresh' : ''}" data-id="${o.id}">
    <div class="o-top"><span class="o-code">#${esc(o.code)}</span><span class="o-type ${o.type}">${typeName[o.type].split(' ')[0]} ${where}</span>
      <span class="o-time ${late ? 'late' : ''}" data-t="${o.created_at}">${ago(o.created_at)}</span></div>
    <div class="o-who"><b>${esc(o.name)}</b><a class="o-call" href="tel:+91${esc(o.phone)}">📞 ${esc(o.phone)}</a></div>
    ${o.address ? `<a class="o-addr" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}" target="_blank" rel="noopener">📍 ${esc(o.address)}</a>` : ''}
    <ul class="o-items">${o.items.map((l) => `<li><span class="q">${l.qty}</span><span>${esc(l.name)}${l.variant ? ` <small>${esc(l.variant)}</small>` : ''}</span></li>`).join('')}</ul>
    ${o.notes ? `<div class="o-note">📝 ${esc(o.notes)}</div>` : ''}
    ${payBox(o)}
    <div class="o-actions">${actions}</div>
    <div class="o-print"><button data-print="kot">🧾 Kitchen ticket</button><button data-print="bill">🖨️ Customer bill</button></div>
  </article>`;
}

let freshIds = new Set();
function renderBoard() {
  const list = [...orders.values()].sort((a, b) => a.created_at - b.created_at);
  const col = (sts) => list.filter((o) => sts.includes(o.status));
  const fill = (el, arr) => { $(el).innerHTML = arr.map((o) => card(o, freshIds.has(o.id))).join(''); };
  const n = col(['new']), k = col(['preparing']), r = col(['ready', 'out_for_delivery']);
  fill('#colNew', n); fill('#colKitchen', k); fill('#colReady', r);
  $('#cNew').textContent = n.length; $('#cKitchen').textContent = k.length; $('#cReady').textContent = r.length;
  const badge = $('#liveBadge');
  badge.textContent = n.length; badge.classList.toggle('zero', !n.length);
  document.title = n.length ? `(${n.length}) New order! · Down Town` : 'Down Town · Admin';
  freshIds = new Set();
}

function upsert(o) {
  const isNew = o.status === 'new' && !orders.has(o.id);
  if (['new', 'preparing', 'ready', 'out_for_delivery'].includes(o.status)) orders.set(o.id, o);
  else orders.delete(o.id);
  if (isNew) {
    freshIds.add(o.id);
    chime();
    toast(`New order #${o.code} · ${money(o.total)}`);
  }
  renderBoard();
}

$('.board').addEventListener('click', async (e) => {
  const pr = e.target.closest('[data-print]');
  if (pr) return printOrder(orders.get(+pr.closest('.ocard').dataset.id), pr.dataset.print);
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const o = orders.get(+b.closest('.ocard').dataset.id);
  const act = b.dataset.act;
  if (act === 'cancelled' && !confirm(`Reject order #${o.code}? The customer will see it as cancelled.`)) return;
  if (act === 'preparing' && o.payment_method === 'upi' && o.payment_status !== 'paid'
    && !confirm(`You haven't confirmed the ${money(o.total)} UPI payment for #${o.code} yet.

Accept the order anyway?`)) return;
  b.disabled = true;
  try {
    const { order } = await api(`/api/admin/orders/${o.id}`, { method: 'PATCH', body: act === 'paid' ? { paid: true } : { status: act } });
    upsert(order);
    if (act === 'preparing' && autoKot()) printOrder(order, 'kot');
  } catch (err) { toast(err.message, 'error'); b.disabled = false; }
});

function connect() {
  es?.close();
  es = new EventSource('/api/admin/stream');
  es.onopen = () => { $('#conn').classList.add('ok'); loadActive(); };
  es.onerror = () => $('#conn').classList.remove('ok');
  es.addEventListener('order', (e) => upsert(JSON.parse(e.data)));
  es.addEventListener('settings', (e) => { settings = JSON.parse(e.data); syncSettingsUI(); });
}

async function loadActive() {
  const { orders: list } = await api('/api/admin/orders?scope=active');
  orders.clear();
  list.forEach((o) => orders.set(o.id, o));
  renderBoard();
}

// ---------------- tabs ----------------
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
  $$('[data-view]').forEach((v) => (v.hidden = v.dataset.view !== b.dataset.tab));
  ({ history: loadHistory, menu: loadMenu, settings: loadSettings })[b.dataset.tab]?.();
});

// ---------------- sales / history ----------------
let rangeDays = 0;
$('#range').addEventListener('click', (e) => {
  const b = e.target.closest('[data-days]'); if (!b) return;
  rangeDays = +b.dataset.days;
  $$('#range button').forEach((x) => x.classList.toggle('active', x === b));
  loadHistory();
});
async function loadHistory() {
  const [s, { orders: list }] = await Promise.all([api('/api/admin/stats'), api(`/api/admin/orders?days=${rangeDays}`)]);
  $('#stats').innerHTML = `
    <div class="stat"><small>Today's orders</small><b>${s.orders}</b><span>${s.delivery} delivery · ${s.takeaway} takeaway · ${s.dinein} dine-in</span></div>
    <div class="stat"><small>Today's sales</small><b>${money(s.revenue)}</b><span>incl. delivery charges</span></div>
    <div class="stat"><small>Paid by UPI / online</small><b>${money(s.online)}</b><span>${s.revenue ? Math.round((s.online / s.revenue) * 100) : 0}% of sales</span></div>
    <div class="stat"><small>Avg. order</small><b>${money(s.orders ? Math.round(s.revenue / s.orders) : 0)}</b><span>per order today</span></div>
    <div class="stat top"><small>Top items today</small>${s.top.length ? `<ol>${s.top.map((t) => `<li>${esc(t.item)} <span>× ${t.qty}</span></li>`).join('')}</ol>` : '<span>No sales yet</span>'}</div>`;
  $('#ordersTable').innerHTML = `<thead><tr><th>Order</th><th>Time</th><th>Customer</th><th>Type</th><th>Items</th><th>Total</th><th>Payment</th><th>Status</th><th>Bill</th></tr></thead>
    <tbody>${list.map((o) => `<tr>
      <td data-l="Order"><b>#${esc(o.code)}</b></td>
      <td data-l="Time">${new Date(o.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
      <td data-l="Customer">${esc(o.name)}<br><span class="muted">${esc(o.phone)}</span></td>
      <td data-l="Type">${typeName[o.type]}${o.table_no ? ' T' + esc(o.table_no) : ''}</td>
      <td class="items" data-l="Items">${o.items.map((l) => `${l.qty}× ${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}`).join(', ')}</td>
      <td data-l="Total"><b>${money(o.total)}</b></td>
      <td data-l="Payment">${{ online: 'Online', upi: 'UPI' }[o.payment_method] || 'Cash'} <span class="paid-badge ${o.payment_status === 'paid' ? '' : 'unpaid'}">${o.payment_status}</span></td>
      <td data-l="Status"><span class="st ${o.status}">${o.status.replace(/_/g, ' ')}</span></td>
      <td data-l="Bill"><button class="a-btn sm" data-bill="${o.id}">🖨️ Print</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">No orders in this period.</td></tr>'}</tbody>`;
  historyById = new Map(list.map((o) => [o.id, o]));
}
let historyById = new Map();
$('#ordersTable').addEventListener('click', (e) => {
  const b = e.target.closest('[data-bill]');
  if (b) printOrder(historyById.get(+b.dataset.bill), 'bill');
});

// ---------------- menu editor ----------------
let menu = [];

// Shrink a phone photo in the browser (max 1000px, JPEG) before uploading, so it stays fast for customers
async function shrinkPhoto(file) {
  let img;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    img = await new Promise((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => bad(new Error('Could not read that photo. Try a JPG or PNG.')); im.src = URL.createObjectURL(file); });
  }
  const k = Math.min(1, 1000 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.82));
}
async function uploadPhoto(file) {
  if (!file.type.startsWith('image/')) throw new Error('Please choose a photo.');
  const blob = await shrinkPhoto(file);
  const res = await fetch('/api/admin/photos', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Upload failed');
  return data.url;
}
function setPick(pick, url, busy = false) {
  const img = pick.querySelector('img');
  img.hidden = !url; if (url) img.src = url;
  pick.classList.toggle('has', !!url);
  pick.querySelector('.ph-empty').hidden = !!url || busy;
  pick.querySelector('.ph-busy').hidden = !busy;
}

const pickHTML = (url, cls = '') => `<label class="photo-pick ${cls} ${url ? 'has' : ''}" title="Tap to ${url ? 'change' : 'add'} the photo">
  <input type="file" accept="image/*" hidden><img src="${url ? esc(url) : ''}" alt="" ${url ? '' : 'hidden'}>
  <span class="ph-empty" ${url ? 'hidden' : ''}><b>📷</b>Add photo</span><span class="ph-busy" hidden>Uploading…</span><span class="ph-edit">📷 Change</span></label>`;

async function loadMenu() {
  ({ menu } = await api('/api/admin/menu'));
  const keep = $('#niCat').value;
  $('#niCat').innerHTML = menu.map((c) => `<option value="${c.id}">${c.icon} ${esc(c.name)}</option>`).join('');
  if (keep) $('#niCat').value = keep;
  $('#menuEditor').innerHTML = menu.map((c) => `<div class="a-card menu-cat" data-cat="${c.id}"><h3>${c.icon} ${esc(c.name)} <span class="muted small">${c.items.length} items</span></h3>
    ${c.items.map((i) => `<div class="mi ${i.available ? '' : 'off'}" data-id="${i.id}">
      ${pickHTML(i.image, 'sm')}
      <div class="mi-main">
        <div class="mi-name"><button class="vbtn" data-veg="${i.veg ? 1 : 0}" title="Tap to switch veg / non-veg"><span class="vmark ${i.veg ? '' : 'nv'}"></span></button>
          <input class="nm" value="${esc(i.name)}" maxlength="60" aria-label="Item name"></div>
        <textarea class="ds" rows="2" maxlength="240" placeholder="Short description customers see">${esc(i.description || '')}</textarea>
        <div class="mi-prices">${i.variants.map((v) => `<label>${v.label ? esc(v.label) + ' ' : ''}₹<input type="number" min="1" inputmode="numeric" data-label="${esc(v.label)}" value="${v.price}"></label>`).join('')}
          <input class="tagin" placeholder="Badge (optional)" value="${esc(i.tag || '')}" maxlength="20"></div>
      </div>
      <div class="mi-side">
        <label class="switch stock"><input type="checkbox" class="av" ${i.available ? 'checked' : ''}><span></span><em>${i.available ? 'In stock' : 'Sold out'}</em></label>
        <button class="btn btn-primary save">Save changes</button>
        <button class="del" title="Delete this item">🗑 Delete</button>
      </div>
    </div>`).join('')}</div>`).join('');
  filterMenu();
}

function filterMenu() {
  const q = $('#menuSearch').value.trim().toLowerCase();
  $$('.menu-cat').forEach((card) => {
    let shown = 0;
    $$('.mi', card).forEach((row) => { const hit = !q || row.querySelector('.nm').value.toLowerCase().includes(q); row.hidden = !hit; shown += hit; });
    card.hidden = !shown;
  });
}
$('#menuSearch').addEventListener('input', filterMenu);

$('#menuEditor').addEventListener('input', (e) => {
  if (e.target.type === 'file' || e.target.classList.contains('av')) return;
  e.target.closest('.mi')?.classList.add('dirty');
});
$('#menuEditor').addEventListener('change', async (e) => {
  const row = e.target.closest('.mi'); if (!row) return;
  if (e.target.type === 'file') {                     // new photo for an existing item → upload & save straight away
    const file = e.target.files[0]; if (!file) return;
    const pick = e.target.closest('.photo-pick'), before = pick.querySelector('img').getAttribute('src');
    setPick(pick, null, true);
    try {
      const url = await uploadPhoto(file);
      await api(`/api/admin/items/${row.dataset.id}`, { method: 'PATCH', body: { image: url } });
      setPick(pick, url); toast('Photo updated');
    } catch (err) { setPick(pick, before); toast(err.message, 'error'); }
    e.target.value = '';
    return;
  }
  if (!e.target.classList.contains('av')) return;
  try {
    await api(`/api/admin/items/${row.dataset.id}`, { method: 'PATCH', body: { available: e.target.checked } });
    row.classList.toggle('off', !e.target.checked);
    e.target.parentElement.querySelector('em').textContent = e.target.checked ? 'In stock' : 'Sold out';
    toast(e.target.checked ? 'Back in stock' : 'Marked sold out');
  } catch (err) { toast(err.message, 'error'); e.target.checked = !e.target.checked; }
});
$('#menuEditor').addEventListener('click', async (e) => {
  const row = e.target.closest('.mi'); if (!row) return;
  const id = row.dataset.id;
  if (e.target.closest('.vbtn')) {
    const b = e.target.closest('.vbtn'); const veg = b.dataset.veg !== '1';
    b.dataset.veg = veg ? 1 : 0; b.firstElementChild.classList.toggle('nv', !veg); row.classList.add('dirty');
  } else if (e.target.closest('.save')) {
    const body = {
      name: row.querySelector('.nm').value, description: row.querySelector('.ds').value, tag: row.querySelector('.tagin').value, veg: row.querySelector('.vbtn').dataset.veg === '1',
      variants: $$('.mi-prices input[type=number]', row).map((inp) => ({ label: inp.dataset.label, price: +inp.value })),
    };
    try { await api(`/api/admin/items/${id}`, { method: 'PATCH', body }); row.classList.remove('dirty'); toast('Saved'); }
    catch (err) { toast(err.message, 'error'); }
  } else if (e.target.closest('.del')) {
    if (!confirm(`Delete "${row.querySelector('.nm').value}" from the menu?\n\nTip: to hide it for today only, switch off "In stock" instead.`)) return;
    await api(`/api/admin/items/${id}`, { method: 'DELETE' }).then(() => { row.remove(); toast('Item deleted'); }, (err) => toast(err.message, 'error'));
  }
});

// ---- add a new item ----
let niImage = null;
const sizeRow = (label = '', price = '') => `<div class="size-row"><input class="sz-label" placeholder="Size name (optional)" maxlength="20" value="${esc(label)}">
  <label class="sz-price">₹<input type="number" min="1" inputmode="numeric" placeholder="Price" value="${price}"></label>
  <button type="button" class="sz-del" title="Remove this size">✕</button></div>`;
function resetAddForm() {
  $('#niName').value = ''; $('#niDesc').value = ''; $('#niTag').value = '';
  $('#niSizes').innerHTML = sizeRow();
  niImage = null; setPick($('#niPhoto'), null);
  syncSizes();
}
function syncSizes() {
  const rows = $$('#niSizes .size-row');
  rows.forEach((r) => { r.querySelector('.sz-del').hidden = rows.length === 1; r.querySelector('.sz-label').hidden = rows.length === 1; });
}
$('#niAddSize').addEventListener('click', () => {
  $('#niSizes').insertAdjacentHTML('beforeend', sizeRow()); syncSizes();
  $$('#niSizes .sz-label').forEach((el, i) => { if (!el.value && i === 0) el.placeholder = 'e.g. Small'; });
  $$('#niSizes .sz-label').at(-1).focus();
});
$('#niSizes').addEventListener('click', (e) => { if (e.target.closest('.sz-del')) { e.target.closest('.size-row').remove(); syncSizes(); } });
$('#niVeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-veg]'); if (!b) return;
  $$('#niVeg button').forEach((x) => x.classList.toggle('on', x === b));
});
$('#niPhoto input').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  setPick($('#niPhoto'), null, true);
  try { niImage = await uploadPhoto(file); setPick($('#niPhoto'), niImage); }
  catch (err) { niImage = null; setPick($('#niPhoto'), null); toast(err.message, 'error'); }
  e.target.value = '';
});
$('#addItem').addEventListener('submit', async (e) => {
  e.preventDefault();
  const rows = $$('#niSizes .size-row');
  const variants = rows.map((r) => ({ label: rows.length > 1 ? r.querySelector('.sz-label').value.trim() : '', price: +r.querySelector('.sz-price input').value }));
  if (variants.some((v) => !(v.price > 0))) return toast('Please enter a price for every size', 'error');
  if (rows.length > 1 && variants.some((v) => !v.label)) return toast('Please name each size (e.g. Small, Large)', 'error');
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    await api('/api/admin/items', { body: {
      category_id: $('#niCat').value, name: $('#niName').value, description: $('#niDesc').value, tag: $('#niTag').value,
      veg: $('#niVeg .on').dataset.veg === '1', image: niImage, variants,
    } });
    toast(`"${$('#niName').value}" added to the menu`);
    resetAddForm(); loadMenu();
  } catch (err) { toast(err.message, 'error'); }
  if (btn) btn.disabled = false;
});
resetAddForm();

// ---------------- settings ----------------
function syncSettingsUI() {
  $('#openSwitch').checked = settings.is_open;
  $('#openLabel').textContent = settings.is_open ? 'Open' : 'Closed';
  $('.shop-open').classList.toggle('closed', !settings.is_open);
  $$('[data-set]').forEach((el) => {
    const v = settings[el.dataset.set];
    if (el.type === 'checkbox') el.checked = v; else if (document.activeElement !== el) el.value = v;
  });
}
async function loadSettings() {
  const r = await api('/api/admin/settings');
  settings = r.settings; syncSettingsUI();
  $('#rzpStatus').innerHTML = r.razorpay
    ? '<span class="paid-badge">RAZORPAY ON</span> Online card / UPI payments through Razorpay are also available.'
    : 'Razorpay is not connected, so it is hidden from customers.';
  renderTableLinks();
}
async function saveSettings(patch) {
  try { ({ settings } = await api('/api/admin/settings', { method: 'PUT', body: patch })); syncSettingsUI(); toast('Settings saved'); }
  catch (err) { toast(err.message, 'error'); }
}
$('#openSwitch').addEventListener('change', (e) => saveSettings({ is_open: e.target.checked }));
$$('input[type=checkbox][data-set]').forEach((el) => el.addEventListener('change', () => saveSettings({ [el.dataset.set]: el.checked })));
$('#saveUpi').addEventListener('click', () => {
  const patch = {};
  $$('input[data-text]').forEach((el) => (patch[el.dataset.set] = el.value.trim()));
  saveSettings(patch);
});
$('#saveSettings').addEventListener('click', () => {
  const patch = {};
  $$('input[type=number][data-set]').forEach((el) => (patch[el.dataset.set] = Math.max(0, +el.value || 0)));
  saveSettings(patch);
});
function renderTableLinks() {
  const n = Math.min(Math.max(+$('#tables').value || 0, 1), 60);
  $('#siteQr').src = '/api/admin/qr?path=/';
  $('#siteUrl').textContent = location.origin.replace(/^https?:\/\//, '');
  $('#qrWarn').hidden = !/^(localhost|127\.|\[::1\])/.test(location.hostname);
  $('#qrPng').href = '/api/admin/qr?path=/&format=png&download=1';
  $('#qrPoster').href = `/admin/qr?tables=${n}`;
  $('#tableLinks').innerHTML = Array.from({ length: n }, (_, i) => {
    const url = `${location.origin}/?table=${i + 1}`;
    return `<div><b>T${i + 1}</b><code>${url}</code><button data-copy="${url}">Copy</button></div>`;
  }).join('');
}
$('#tables').addEventListener('input', renderTableLinks);
$('#tableLinks').addEventListener('click', (e) => {
  const u = e.target.dataset.copy;
  if (u) navigator.clipboard.writeText(u).then(() => toast('Link copied'));
});

// ---------------- boot ----------------
async function start() {
  $('#login').hidden = true; $('#app').hidden = false;
  syncSoundBtn();
  if (!audio || audio.state !== 'running') $('#soundBanner').hidden = !soundOn;
  syncPrintUI();
  enablePush('/api/admin/push', false).then(syncPushUI).catch(() => syncPushUI('error'));
  await loadSettings().catch(() => {});
  connect();
  // keep "x min ago" fresh, and re-ring while new orders are waiting
  clearInterval(tickTimer); clearInterval(ringTimer);
  tickTimer = setInterval(() => $$('.o-time').forEach((el) => (el.textContent = ago(+el.dataset.t))), 30_000);
  ringTimer = setInterval(() => { if ([...orders.values()].some((o) => o.status === 'new')) chime(); }, 12_000);
}

(async () => {
  const { admin } = await fetch('/api/admin/me').then((r) => r.json());
  admin ? start() : showLogin();
})();

// ---------------- phone alerts (push) & printing ----------------
function syncPushUI(state) {
  const msg = {
    on: '✓ Alerts are on for this device.',
    default: 'Alerts are off on this device.',
    denied: 'Alerts are blocked. Allow notifications for this site in your browser settings, then reload.',
    unsupported: 'This browser cannot show alerts. On iPhone, add this page to the Home Screen first.',
    error: 'Could not turn on alerts. Check your internet and try again.',
  };
  $('#pushStatus').textContent = msg[state] || '';
  $('#pushBtn').hidden = state === 'on' || state === 'unsupported' || state === 'denied';
  $('#pushTest').hidden = state !== 'on';
  $('#pushBanner').hidden = !(state === 'default' && pushSupported());
}
async function turnOnPush() {
  try { syncPushUI(await enablePush('/api/admin/push', true)); } catch { syncPushUI('error'); }
}
$('#pushBtn').addEventListener('click', turnOnPush);
$('#pushBanner').addEventListener('click', turnOnPush);
$('#pushTest').addEventListener('click', async () => {
  try { await api('/api/admin/push/test', { body: {} }); toast('Test alert sent. It should appear in a few seconds.'); }
  catch (err) { toast(err.message, 'error'); }
});
function syncPrintUI() { $('#autoKot').checked = autoKot(); }
$('#autoKot').addEventListener('change', (e) => localStorage.setItem('dt_autokot', e.target.checked ? '1' : '0'));
