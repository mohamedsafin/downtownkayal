import { $, $$, esc, money, toast, enablePush, pushSupported, localNotify, blinkTitle, iosNeedsInstall, iosHelpHTML } from '/common.js';
import { kotHTML, billHTML, printReceipt } from '/receipt.js';
import { kot as kotTicket, bill as billTicket, testPage as testTicket } from '/escpos.js';

const orders = new Map(); // id -> order (active ones)
let settings = {};
let soundOn = localStorage.getItem('dt_sound') !== '0';
let pushState = 'default';
let audio, es, ringTimer, tickTimer;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error('Please log in'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

// ---------------- printing ----------------
let store = null; // shop details for printed bills
async function getStore() { store ??= (await fetch('/api/menu').then((r) => r.json())).store; return store; }
let printerInfo = { online: false };
// How this device prints (saved per device): pos = built-in printer of an Android POS through the RawBT app,
// network = Wi-Fi/LAN printer through the print helper on a Windows computer, dialog = the browser's print window.
function printMode() {
  const m = localStorage.getItem('dt_print_mode');
  if (['pos', 'network', 'dialog'].includes(m)) return m;
  if (/SUNMI|V2s|V2_PRO|T2s?\b|D2s?\b/i.test(navigator.userAgent)) return 'pos';
  return settings.printer_ip ? 'network' : 'dialog';
}
const posWidth = () => +(localStorage.getItem('dt_pos_width') || 58);
// Hand ESC/POS bytes to RawBT, which prints them on the device's printer (RawBT's documented web intent)
function rawbtPrint(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  location.href = `intent:base64,${btoa(bin)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
}
async function printOrder(o, kind) {
  const mode = printMode();
  if (mode === 'pos') {
    const s = store || await getStore();
    return rawbtPrint(kind === 'kot' ? kotTicket(o, (o.edits || 0) > 0, posWidth()) : billTicket(o, s, posWidth()));
  }
  if (mode === 'network') {
    if (printerInfo.online && settings.printer_ip) { // send to the network printer through the print helper
      try { await api('/api/admin/print', { body: { kind, orderId: o.id } }); toast(`${kind === 'kot' ? 'Kitchen ticket' : 'Bill'} sent to the printer`); return; }
      catch (err) { toast(err.message + ' Opening the print window instead.', 'error'); }
    } else toast('The printer computer is not connected. Opening the print window instead.', 'error');
  }
  const s = await getStore();
  printReceipt(kind === 'kot' ? kotHTML(o, s) : billHTML(o, s));
}
function syncPrintMode() {
  const m = printMode();
  $('#printMode').value = m;
  $$('#printerCard [data-mode]').forEach((el) => (el.hidden = el.dataset.mode !== m));
  $('#autoKotRow').hidden = m === 'network'; // the network printer has its own automatic setting
  $('#posWidth').value = String(posWidth());
}
const autoKot = () => localStorage.getItem('dt_autokot') === '1';

// ---------------- auth ----------------
function showLogin() {
  es?.close(); clearInterval(ringTimer); clearInterval(tickTimer);
  $('#app').hidden = true; $('#login').hidden = false; $('#pw').focus();
}
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  // ask for notification permission right on the tap (browsers only allow it from a tap)
  const asked = pushSupported() && Notification.permission === 'default' ? Notification.requestPermission().catch(() => {}) : null;
  try {
    await api('/api/admin/login', { body: { password: $('#pw').value } });
    $('#pw').value = '';
    unlockAudio(); // the login tap counts as a user gesture
    start();
    asked?.then(() => enablePush('/api/admin/push', false).then(syncPushUI).catch(pushFailed));
  } catch (err) { $('#loginErr').textContent = err.message; }
});
const logout = async () => { await api('/api/admin/logout', { body: {} }).catch(() => {}); showLogin(); };
$('#logoutBtn').addEventListener('click', logout);
$('#logoutBtn2').addEventListener('click', logout);

// ---------------- sound ----------------
function unlockAudio() {
  try { audio ??= new AudioContext(); audio.resume(); } catch {}
  $('#soundBanner').hidden = true;
  syncBanners();
}
// New-order sounds, built with the Web Audio API (no sound files). A compressor keeps them loud without distortion.
let tone = localStorage.getItem('dt_tone') || 'alarm';
let toneVol = +(localStorage.getItem('dt_tone_vol') || 100) / 100;
function beep(out, t, f, len, type = 'square', f2 = null) {
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.linearRampToValueAtTime(f2, t + len);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(1, t + 0.01);
  g.gain.setValueAtTime(1, t + len - 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(out); o.start(t); o.stop(t + len + 0.02);
}
function playTone(name = tone) {
  if (!audio || audio.state !== 'running') return;
  const t = audio.currentTime + 0.02;
  const comp = audio.createDynamicsCompressor(), master = audio.createGain();
  comp.threshold.value = -10; comp.ratio.value = 12;
  master.gain.value = toneVol * (name === 'chime' ? 0.6 : 0.9);
  master.connect(comp).connect(audio.destination);
  if (name === 'alarm') { // fast two-tone beeping, like a kitchen alarm (about 2.5 s)
    for (let i = 0; i < 10; i++) beep(master, t + i * 0.25, i % 2 ? 1760 : 1320, 0.18);
  } else if (name === 'siren') { // rising and falling sweep
    for (let i = 0; i < 3; i++) { beep(master, t + i * 0.9, 700, 0.45, 'sawtooth', 1500); beep(master, t + i * 0.9 + 0.45, 1500, 0.45, 'sawtooth', 700); }
  } else if (name === 'bell') { // old phone ring: ring-ring, pause, ring-ring
    for (const start of [0, 0.5, 1.4, 1.9]) for (let k = 0; k < 8; k++) {
      beep(master, t + start + k * 0.05, 1280, 0.045, 'triangle'); beep(master, t + start + k * 0.05, 1700, 0.045, 'sine');
    }
  } else { // soft chime
    [[880, 0], [1175, .16], [1568, .32]].forEach(([f, d]) => beep(master, t + d, f, 0.5, 'triangle'));
  }
}
function chime() {
  if (!soundOn || !audio || audio.state !== 'running') return;
  playTone();
  navigator.vibrate?.([400, 150, 400, 150, 400]);
}
function syncSoundBtn() {
  $('#soundBtn').classList.toggle('off', !soundOn);
  $('#soundBtn').innerHTML = soundOn ? '🔔<span class="sm-hide"> Sound on</span>' : '🔕<span class="sm-hide"> Sound off</span>';
}
$('#soundBtn').addEventListener('click', () => {
  soundOn = !soundOn; localStorage.setItem('dt_sound', soundOn ? '1' : '0');
  unlockAudio(); syncSoundBtn(); if (soundOn) chime();
});
$('#soundBanner').addEventListener('click', () => {
  unlockAudio(); chime();
  if (pushState === 'default' || pushState === 'error') turnOnPush();
});
// one banner at a time: sound first (it also turns on alerts), then alerts
function syncBanners() {
  const soundOff = !$('#soundBanner').hidden;
  const pushOff = ((pushState === 'default' || pushState === 'error') && pushSupported()) || iosNeedsInstall();
  $('#soundBanner').textContent = soundOff && pushOff && !iosNeedsInstall() ? '🔔 Tap here to turn on the order sound and popup alerts' : '🔔 Tap to turn on the order sound';
  $('#pushBanner').hidden = soundOff || !pushOff;
}

// ---------------- live orders ----------------
const mins = (t) => Math.floor((Date.now() - t) / 60000);
const ago = (t) => { const m = mins(t); return m < 1 ? 'just now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d+`; };
const waitCls = (t) => { const m = mins(t); return m < 10 ? 'ok' : m < 20 ? 'warn' : 'late'; };
const typeName = { delivery: '🛵 Delivery', takeaway: '🛍️ Takeaway', dinein: '🍽️ Dine-in' };
const typeChip = (o) => ({ delivery: '🛵 Delivery', takeaway: '🛍️ Parcel', dinein: `🍽️ Dine-in${o.table_no ? ` T${esc(o.table_no)}` : ''}` })[o.type];

function payBox(o) {
  const paid = o.payment_status === 'paid';
  if (paid) return `<div class="o-paybox ok"><span>✓ ${{ upi: 'Paid by UPI', online: 'Paid online', cash: 'Paid in cash' }[o.payment_method]}</span><b>${money(o.total)}</b></div>`;
  if (o.payment_method === 'upi') return `<div class="o-paybox check">
      <div class="o-payrow"><div><small>Check your UPI app for</small><b>${money(o.total)}</b>
        <div class="utr">Transaction ID <code>${esc(o.upi_ref || '—')}</code></div></div>
      <button class="btn btn-green" data-act="paid">✓ Payment received</button></div>
      ${shotLine(o)}</div>`;
  return `<div class="o-paybox cash"><div><small>${o.type === 'delivery' ? 'Collect cash on delivery' : 'Collect at the counter'}</small><b>${money(o.total)}</b></div>
      <button class="btn btn-outline" data-act="paid">Mark paid</button></div>`;
}

// what the screenshot check found, shown on the order card
function shotLine(o) {
  const c = o.pay_check;
  if (!o.pay_shot_id || !c) return '<div class="o-shot none"><span>No payment screenshot</span></div>';
  const n = (c.warnings || []).length;
  return `<div class="o-shot ${n ? 'warn' : 'ok'}"><span>${n ? `⚠ Screenshot OK, ${n} warning${n > 1 ? 's' : ''}` : '✓ Screenshot checks passed'}</span>
    <button data-shot="${o.pay_shot_id}">View screenshot</button></div>`;
}

function card(o, fresh) {
  const main = {
    new: `<button class="btn btn-primary big" data-act="preparing">Accept order</button>`,
    preparing: `<button class="btn btn-dark big" data-act="ready">Food is ready</button>`,
    ready: o.type === 'delivery' ? `<button class="btn btn-dark big" data-act="out_for_delivery">Send for delivery</button>`
      : `<button class="btn btn-green big" data-act="completed">${o.type === 'dinein' ? 'Served to table' : 'Customer picked up'}</button>`,
    out_for_delivery: `<button class="btn btn-green big" data-act="completed">Delivered</button>`,
  }[o.status] || '';
  return `<article class="ocard st-${o.status} ${fresh ? 'fresh' : ''}" data-id="${o.id}">
    <div class="o-top">
      <span class="o-code">#${esc(o.code)}</span>
      <span class="o-type ${o.type}">${typeChip(o)}</span>
      <span class="o-time w-${waitCls(o.created_at)}" data-t="${o.created_at}"><i></i>${ago(o.created_at)}</span>
    </div>
    ${o.status === 'out_for_delivery' ? '<div class="o-flag">🛵 Out for delivery</div>' : ''}
    ${o.edits ? `<div class="o-flag edited">✎ Changed by the customer${o.edits > 1 ? ` (${o.edits} times)` : ''}</div>` : ''}
    <ul class="o-items">${o.items.map((l) => `<li><span class="q">${l.qty}×</span><span>${esc(l.name)}${l.variant ? ` <small>${esc(l.variant)}</small>` : ''}</span></li>`).join('')}</ul>
    ${o.notes ? `<div class="o-note">📝 ${esc(o.notes)}</div>` : ''}
    <div class="o-who"><b>${esc(o.name)}</b><a class="o-call" href="tel:+91${esc(o.phone)}">📞 Call</a></div>
    ${o.address ? `<a class="o-addr" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}" target="_blank" rel="noopener">📍 ${esc(o.address)}</a>` : ''}
    ${payBox(o)}
    <div class="o-actions">${main}</div>
    <div class="o-print">
      <button data-print="kot">🧾 KOT</button><button data-print="bill">🖨️ Bill</button>
      ${['new', 'preparing'].includes(o.status) ? '<button class="o-reject" data-act="cancelled">Reject</button>' : ''}
    </div>
  </article>`;
}

let freshIds = new Set();
function renderBoard() {
  const list = [...orders.values()].sort((a, b) => a.created_at - b.created_at);
  const col = (sts) => list.filter((o) => sts.includes(o.status));
  const fill = (el, arr) => { $(el).innerHTML = arr.map((o) => card(o, freshIds.has(o.id))).join(''); };
  const n = col(['new']), k = col(['preparing']), r = col(['ready', 'out_for_delivery']);
  fill('#colNew', n); fill('#colKitchen', k); fill('#colReady', r);
  $('#cNew').textContent = $('#tNew').textContent = n.length;
  $('#cKitchen').textContent = $('#tKitchen').textContent = k.length;
  $('#cReady').textContent = $('#tReady').textContent = r.length;
  $('#tNew').parentElement.classList.toggle('alert', n.length > 0);
  const badge = $('#liveBadge');
  badge.textContent = n.length; badge.classList.toggle('zero', !n.length);
  // flashing banner until every new order is accepted
  const nb = $('#newBanner');
  nb.hidden = !n.length;
  if (n.length) nb.innerHTML = `<span>🔔 ${n.length === 1 ? `New order #${esc(n[0].code)} · ${money(n[0].total)}` : `${n.length} new orders waiting`}</span><u>Tap to see</u>`;
  document.title = n.length ? `(${n.length}) New order! · Down Town` : 'Down Town · Kitchen';
  freshIds = new Set();
}

function showStage(stage) {
  $('#board').dataset.stage = stage;
  $$('#stageTabs button').forEach((b) => b.classList.toggle('active', b.dataset.stage === stage));
}
$('#stageTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-stage]'); if (b) showStage(b.dataset.stage); });
$('#newBanner').addEventListener('click', () => {
  unlockAudio();
  $('[data-tab=live]').click(); showStage('new');
  $('#colNew .ocard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

function upsert(o) {
  const isNew = o.status === 'new' && !orders.has(o.id);
  const prev = orders.get(o.id);
  if (prev && (o.edits || 0) > (prev.edits || 0)) { // the customer changed an order already on the board
    freshIds.add(o.id); chime();
    toast(`#${o.code} was changed by the customer · now ${money(o.total)}`);
    if (document.hidden) {
      localNotify(`Order #${o.code} changed · ${money(o.total)}`, { body: o.items.map((l) => `${l.qty}× ${l.name}`).join(', '), tag: `order-${o.code}`, url: '/admin/', sticky: true });
      blinkTitle(`✎ #${o.code} changed`);
    }
  }
  if (['new', 'preparing', 'ready', 'out_for_delivery'].includes(o.status)) orders.set(o.id, o);
  else orders.delete(o.id);
  if (isNew) {
    freshIds.add(o.id);
    chime();
    toast(`New order #${o.code} · ${money(o.total)}`);
    if (document.hidden) {
      // backup for when push is off or slow: same tag as the push alert, so it never shows twice
      const items = o.items.map((l) => `${l.qty}× ${l.name}`).join(', ');
      localNotify(`New order #${o.code} · ${money(o.total)}`, { body: `${typeName[o.type]} · ${o.name}\n${items}`, tag: `order-${o.code}`, url: '/admin/', sticky: true });
      blinkTitle(`🔔 New order #${o.code}`);
    }
  }
  renderBoard();
}

const nextStage = { preparing: 'kitchen', ready: 'ready', out_for_delivery: 'ready' };
$('#board').addEventListener('click', async (e) => {
  const pr = e.target.closest('[data-print]');
  if (pr) return printOrder(orders.get(+pr.closest('.ocard').dataset.id), pr.dataset.print);
  const sb = e.target.closest('[data-shot]');
  if (sb) return openShot(orders.get(+sb.closest('.ocard').dataset.id));
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const o = orders.get(+b.closest('.ocard').dataset.id);
  const act = b.dataset.act;
  if (act === 'cancelled' && !confirm(`Reject order #${o.code}? The customer will see it as cancelled.`)) return;
  if (act === 'preparing' && o.payment_method === 'upi' && o.payment_status !== 'paid'
    && !confirm(`You haven't confirmed the ${money(o.total)} UPI payment for #${o.code} yet.\n\nAccept the order anyway?`)) return;
  b.disabled = true;
  try {
    const { order } = await api(`/api/admin/orders/${o.id}`, { method: 'PATCH', body: act === 'paid' ? { paid: true } : { status: act } });
    upsert(order);
    // browser print on accept, unless the network printer already prints tickets by itself
    if (act === 'preparing' && autoKot() && printMode() !== 'network') printOrder(order, 'kot');
    // on phones, stay on "New" while more orders wait there
    if (nextStage[act] && !(act === 'preparing' && [...orders.values()].some((x) => x.status === 'new'))) showStage(nextStage[act]);
    if (act === 'completed') toast(`#${o.code} done ✓`);
  } catch (err) { toast(err.message, 'error'); b.disabled = false; }
});

function setConn(ok) {
  $('#conn').classList.toggle('ok', ok);
  $('#connLabel').textContent = ok ? 'Live' : 'Reconnecting';
}
function connect() {
  es?.close();
  es = new EventSource('/api/admin/stream');
  es.onopen = () => { setConn(true); loadActive(); };
  es.onerror = () => setConn(false);
  es.addEventListener('order', (e) => upsert(JSON.parse(e.data)));
  es.addEventListener('settings', (e) => { settings = JSON.parse(e.data); syncSettingsUI(); refreshShopState(); });
  es.addEventListener('printer', (e) => { printerInfo = JSON.parse(e.data); syncPrinterUI(); });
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
  scrollTo(0, 0);
  ({ history: loadHistory, menu: loadMenu, settings: loadSettings })[b.dataset.tab]?.();
});

// ---------------- sales ----------------
let rangeDays = 0;
let historyById = new Map();
$('#range').addEventListener('click', (e) => {
  const b = e.target.closest('[data-days]'); if (!b) return;
  rangeDays = +b.dataset.days;
  $$('#range button').forEach((x) => x.classList.toggle('active', x === b));
  loadHistory();
});

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function weekChart(week) {
  const max = Math.max(...week.map((d) => d.revenue), 1);
  return week.map((d, i) => {
    const day = new Date(d.start + 5.5 * 3600_000);
    const name = i === week.length - 1 ? 'Today' : DAY[day.getUTCDay()];
    const h = d.revenue ? Math.max(3, Math.round((d.revenue / max) * 100)) : 0;
    const tip = `${name}: ${money(d.revenue)} from ${d.orders} order${d.orders === 1 ? '' : 's'}`;
    return `<div class="bar ${i === week.length - 1 ? 'today' : ''}" tabindex="0" aria-label="${tip}" data-tip="${tip}">
      ${i === week.length - 1 && d.revenue ? `<em>${money(d.revenue)}</em>` : ''}
      <span style="height:${h}%"></span><small>${name}</small></div>`;
  }).join('');
}

async function loadHistory() {
  const [s, { orders: list }] = await Promise.all([api('/api/admin/stats'), api(`/api/admin/orders?days=${rangeDays}`)]);
  const upi = s.revenue - s.cash;
  $('#stats').innerHTML = `
    <div class="stat hero"><small>Today's sales</small><b>${money(s.revenue)}</b><span>${s.orders} order${s.orders === 1 ? '' : 's'} · avg ${money(s.orders ? Math.round(s.revenue / s.orders) : 0)}</span></div>
    <div class="stat"><small>UPI / online</small><b>${money(upi)}</b><span>${s.revenue ? Math.round((upi / s.revenue) * 100) : 0}% of today</span></div>
    <div class="stat"><small>Cash</small><b>${money(s.cash)}</b><span>${s.revenue ? Math.round((s.cash / s.revenue) * 100) : 0}% of today</span></div>
    <div class="stat"><small>Order types today</small><b class="types">🛵 ${s.delivery} · 🛍️ ${s.takeaway} · 🍽️ ${s.dinein}</b><span>delivery · parcel · dine-in</span></div>`;
  $('#weekChart').innerHTML = weekChart(s.week || []);
  $('#topItems').innerHTML = s.top.length ? s.top.map((t) => `<li><span>${esc(t.item)}</span><b>× ${t.qty}</b></li>`).join('') : '<li class="muted">No sales yet today</li>';
  $('#ordersTable').innerHTML = `<thead><tr><th>Order</th><th>Time</th><th>Customer</th><th>Type</th><th>Items</th><th>Total</th><th>Payment</th><th>Status</th><th>Bill</th></tr></thead>
    <tbody>${list.map((o) => `<tr>
      <td data-l="Order"><b>#${esc(o.code)}</b></td>
      <td data-l="Time">${new Date(o.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
      <td data-l="Customer">${esc(o.name)}<br><span class="muted">${esc(o.phone)}</span></td>
      <td data-l="Type">${typeName[o.type]}${o.table_no ? ' T' + esc(o.table_no) : ''}</td>
      <td class="items" data-l="Items">${o.items.map((l) => `${l.qty}× ${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}`).join(', ')}</td>
      <td data-l="Total"><b>${money(o.total)}</b></td>
      <td data-l="Payment">${{ online: 'Online', upi: 'UPI' }[o.payment_method] || 'Cash'} <span class="paid-badge ${o.payment_status === 'paid' ? '' : 'unpaid'}">${{ paid: 'Paid', rejected: 'Rejected' }[o.payment_status] || 'Unpaid'}</span></td>
      <td data-l="Status"><span class="st ${o.status}">${o.status.replace(/_/g, ' ')}</span></td>
      <td data-l="Bill"><button class="pill-btn sm" data-bill="${o.id}">🖨️ Print</button>${o.pay_shot_id ? ` <button class="pill-btn sm" data-hshot="${o.id}">🧾 Screenshot</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">No orders in this period.</td></tr>'}</tbody>`;
  historyById = new Map(list.map((o) => [o.id, o]));
}
$('#ordersTable').addEventListener('click', (e) => {
  const b = e.target.closest('[data-bill]');
  if (b) printOrder(historyById.get(+b.dataset.bill), 'bill');
  const h = e.target.closest('[data-hshot]');
  if (h) openShot(historyById.get(+h.dataset.hshot));
});
// chart tooltip (hover on desktop, tap on phones)
{
  const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.hidden = true; document.body.append(tip);
  const show = (bar) => {
    if (!bar) { tip.hidden = true; return; }
    tip.textContent = bar.dataset.tip; tip.hidden = false;
    const r = bar.querySelector('span').getBoundingClientRect(), t = tip.getBoundingClientRect();
    tip.style.left = Math.min(innerWidth - t.width - 8, Math.max(8, r.left + r.width / 2 - t.width / 2)) + 'px';
    tip.style.top = Math.max(8, r.top + scrollY - t.height - 10) + 'px';
  };
  $('#weekChart').addEventListener('pointerover', (e) => show(e.target.closest('.bar')));
  $('#weekChart').addEventListener('pointerleave', () => show(null));
  $('#weekChart').addEventListener('focusin', (e) => show(e.target.closest('.bar')));
  $('#weekChart').addEventListener('focusout', () => show(null));
}

// ---------------- menu ----------------
let menu = [];
let catFilter = 'all';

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

const priceText = (i) => i.variants.map((v) => `${v.label ? esc(v.label) + ' ' : ''}₹${v.price}`).join(' · ');
const rowHTML = (i) => `<div class="mrow ${i.available ? '' : 'off'}" data-id="${i.id}">
  <button class="drag" aria-label="Drag to reorder ${esc(i.name)}" title="Drag to reorder">⠿</button>
  <label class="thumb ${i.image ? 'has' : ''}" title="${i.image ? 'Change' : 'Add'} photo">
    <input type="file" accept="image/*" hidden>
    ${i.image ? `<img src="${esc(i.image)}" alt="" loading="lazy">` : ''}<span class="cam">📷</span>${i.image ? '' : '<em>Add photo</em>'}
  </label>
  <div class="mrow-main">
    <b><span class="vmark ${i.veg ? '' : 'nv'}"></span>${esc(i.name)}${i.tag ? ` <span class="tag">${esc(i.tag)}</span>` : ''}</b>
    <span class="prices">${priceText(i)}</span>
  </div>
  <label class="stock" title="In stock"><span class="switch"><input type="checkbox" class="av" ${i.available ? 'checked' : ''}><span></span></span><em>${i.available ? 'In stock' : 'Sold out'}</em></label>
</div>`;

async function loadMenu() {
  ({ menu } = await api('/api/admin/menu'));
  $('#catFilter').innerHTML = `<button data-cat="all">All</button>` + menu.map((c) => `<button data-cat="${c.id}">${c.icon} ${esc(c.name)}</button>`).join('');
  $('#ipCat').innerHTML = menu.map((c) => `<option value="${c.id}">${c.icon} ${esc(c.name)}</option>`).join('');
  $('#menuEditor').innerHTML = menu.map((c) => `<div class="a-card menu-cat" data-cat="${c.id}">
    <h3>${c.icon} ${esc(c.name)} <span class="muted small">${c.items.length} item${c.items.length === 1 ? '' : 's'}</span></h3>
    <div class="mlist">${c.items.map(rowHTML).join('') || '<p class="muted small">No items yet.</p>'}</div></div>`).join('');
  filterMenu();
}
const findItem = (id) => menu.flatMap((c) => c.items).find((i) => i.id === id);

function filterMenu() {
  const q = $('#menuSearch').value.trim().toLowerCase();
  $$('#catFilter button').forEach((b) => b.classList.toggle('active', b.dataset.cat === catFilter));
  $$('.menu-cat').forEach((card) => {
    let shown = 0;
    $$('.mrow', card).forEach((row) => {
      const hit = !q || findItem(+row.dataset.id)?.name.toLowerCase().includes(q);
      row.hidden = !hit; shown += hit;
    });
    card.hidden = (catFilter !== 'all' && card.dataset.cat !== catFilter) || (q && !shown);
  });
}
$('#menuSearch').addEventListener('input', filterMenu);
$('#catFilter').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { catFilter = b.dataset.cat; filterMenu(); } });

$('#menuEditor').addEventListener('change', async (e) => {
  const row = e.target.closest('.mrow'); if (!row) return;
  const id = +row.dataset.id;
  if (e.target.type === 'file') { // quick photo change straight from the list
    const file = e.target.files[0]; if (!file) return;
    const thumb = e.target.closest('.thumb'); thumb.classList.add('busy');
    try {
      const url = await uploadPhoto(file);
      await api(`/api/admin/items/${id}`, { method: 'PATCH', body: { image: url } });
      findItem(id).image = url;
      row.outerHTML = rowHTML(findItem(id));
      toast('Photo updated');
    } catch (err) { toast(err.message, 'error'); thumb.classList.remove('busy'); }
    return;
  }
  if (!e.target.classList.contains('av')) return;
  try {
    await api(`/api/admin/items/${id}`, { method: 'PATCH', body: { available: e.target.checked } });
    findItem(id).available = e.target.checked;
    row.classList.toggle('off', !e.target.checked);
    row.querySelector('.stock em').textContent = e.target.checked ? 'In stock' : 'Sold out';
    toast(e.target.checked ? 'Back in stock' : 'Marked sold out');
  } catch (err) { toast(err.message, 'error'); e.target.checked = !e.target.checked; }
});
$('#menuEditor').addEventListener('click', (e) => {
  const row = e.target.closest('.mrow');
  if (!row || e.target.closest('.thumb, .stock, .drag')) return;
  openEditor(findItem(+row.dataset.id));
});
$('#addItemBtn').addEventListener('click', () => openEditor(null));

// ---- drag to reorder (works with mouse and touch) ----
$('#menuEditor').addEventListener('pointerdown', (e) => {
  const handle = e.target.closest('.drag'); if (!handle) return;
  e.preventDefault();
  const row = handle.closest('.mrow'), list = row.parentElement;
  const before = $$('.mrow', list).map((r) => r.dataset.id).join();
  row.classList.add('dragging');
  handle.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const others = $$('.mrow:not(.dragging)', list);
    const after = others.find((r) => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
    after ? list.insertBefore(row, after) : list.append(row);
    // keep the row in view near the screen edges
    if (ev.clientY < 90) scrollBy(0, -12); else if (ev.clientY > innerHeight - 110) scrollBy(0, 12);
  };
  const up = async () => {
    handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
    row.classList.remove('dragging');
    const ids = $$('.mrow', list).map((r) => +r.dataset.id);
    if (ids.join() === before) return;
    try {
      await api('/api/admin/items/order', { method: 'PUT', body: { ids } });
      const cat = menu.find((c) => c.id === list.closest('.menu-cat').dataset.cat);
      cat.items.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      toast('Order saved');
    } catch (err) { toast(err.message, 'error'); loadMenu(); }
  };
  handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
});

// ---- item editor panel (add + edit) ----
let editing = null, ipImage = null;
const sizeRow = (label = '', price = '') => `<div class="size-row"><input class="sz-label" placeholder="Size, e.g. 2 pcs" maxlength="20" value="${esc(label)}">
  <label class="sz-price">₹<input type="number" min="1" inputmode="numeric" placeholder="Price" value="${price}"></label>
  <button type="button" class="sz-del" aria-label="Remove this size">✕</button></div>`;
function syncSizes() {
  const rows = $$('#ipSizes .size-row');
  rows.forEach((r) => { r.querySelector('.sz-del').hidden = rows.length === 1; r.querySelector('.sz-label').hidden = rows.length === 1; });
}
function setVeg(v) { $$('#ipVeg button').forEach((b) => b.classList.toggle('on', b.dataset.veg === (v ? '1' : '0'))); }
function openEditor(item) {
  editing = item;
  $('#ipTitle').textContent = item ? 'Edit item' : 'Add a new item';
  $('#ipName').value = item?.name || '';
  $('#ipCat').value = item?.category_id || (catFilter !== 'all' ? catFilter : menu[0]?.id);
  $('#ipDesc').value = item?.description || '';
  $('#ipTag').value = item?.tag || '';
  $('#ipAvail').checked = item ? item.available : true;
  $('#ipNoFee').checked = !!item?.no_delivery_fee;
  setVeg(item ? item.veg : true);
  $('#ipSizes').innerHTML = (item?.variants || [{ label: '', price: '' }]).map((v) => sizeRow(v.label, v.price)).join('');
  syncSizes();
  ipImage = item?.image || null; setPick($('#ipPhoto'), ipImage);
  $('#ipDelete').hidden = !item;
  $('#ipSave').textContent = item ? 'Save changes' : 'Add to menu';
  $('#itemPanel').showModal();
  $('.ip-body').scrollTop = 0;
}
$('#ipAddSize').addEventListener('click', () => {
  $('#ipSizes').insertAdjacentHTML('beforeend', sizeRow()); syncSizes();
  $$('#ipSizes .sz-label').at(-1).focus();
});
$('#ipSizes').addEventListener('click', (e) => { if (e.target.closest('.sz-del')) { e.target.closest('.size-row').remove(); syncSizes(); } });
$('#ipVeg').addEventListener('click', (e) => { const b = e.target.closest('[data-veg]'); if (b) setVeg(b.dataset.veg === '1'); });
$('#ipPhoto input').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  const before = ipImage;
  setPick($('#ipPhoto'), null, true);
  try { ipImage = await uploadPhoto(file); setPick($('#ipPhoto'), ipImage); }
  catch (err) { ipImage = before; setPick($('#ipPhoto'), before); toast(err.message, 'error'); }
  e.target.value = '';
});
$('#itemPanel').addEventListener('click', (e) => {
  if (e.target === $('#itemPanel') || e.target.closest('[data-close]')) $('#itemPanel').close();
});
$('#itemForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const rows = $$('#ipSizes .size-row');
  const variants = rows.map((r) => ({ label: rows.length > 1 ? r.querySelector('.sz-label').value.trim() : '', price: +r.querySelector('.sz-price input').value }));
  if (!$('#ipName').value.trim()) return toast('Please enter the item name', 'error');
  if (variants.some((v) => !(v.price > 0))) return toast('Please enter a price for every size', 'error');
  if (rows.length > 1 && variants.some((v) => !v.label)) return toast('Please name each size (e.g. 2 pcs, 5 pcs)', 'error');
  const body = {
    category_id: $('#ipCat').value, name: $('#ipName').value, description: $('#ipDesc').value, tag: $('#ipTag').value,
    veg: $('#ipVeg .on')?.dataset.veg === '1', image: ipImage, variants, available: $('#ipAvail').checked, no_delivery_fee: $('#ipNoFee').checked,
  };
  const btn = $('#ipSave'); btn.disabled = true;
  try {
    if (editing) await api(`/api/admin/items/${editing.id}`, { method: 'PATCH', body });
    else {
      const { item } = await api('/api/admin/items', { body });
      if (!body.available) await api(`/api/admin/items/${item.id}`, { method: 'PATCH', body: { available: false } });
    }
    $('#itemPanel').close();
    toast(editing ? 'Saved' : `"${body.name}" added to the menu`);
    loadMenu();
  } catch (err) { toast(err.message, 'error'); }
  btn.disabled = false;
});
$('#ipDelete').addEventListener('click', async () => {
  if (!editing || !confirm(`Delete "${editing.name}" from the menu?\n\nTip: to hide it for today only, switch off "In stock" instead.`)) return;
  try { await api(`/api/admin/items/${editing.id}`, { method: 'DELETE' }); $('#itemPanel').close(); toast('Item deleted'); loadMenu(); }
  catch (err) { toast(err.message, 'error'); }
});

// ---------------- payment screenshot review ----------------
let shotOrder = null;
const FIELD_ROWS = [
  ['merchant', 'Merchant', (x) => x.merchant, (e) => e.merchant],
  ['upi', 'UPI ID', (x) => x.upi, (e) => e.upi],
  ['amount', 'Amount', (x) => x.amount && '₹' + x.amount, (e) => '₹' + e.amount],
  ['order', 'Order ID', (x) => x.orderId, (e) => e.orderId],
  ['note', 'Payment note', (x) => x.note, (e) => `Down Town order ${e.orderId}`],
  ['status', 'Status', (x) => x.status, () => 'Completed / Successful'],
  ['duplicate', 'Transaction ID (UTR)', (x) => x.utr, () => 'Not used before'],
  ['date', 'Payment date', (x) => x.date, () => 'Today'],
];
async function openShot(o) {
  if (!o?.pay_shot_id) return;
  shotOrder = o;
  $('#spTitle').textContent = `#${o.code} payment`;
  $('#spBody').innerHTML = '<p class="muted">Loading…</p>';
  $('#spFoot').hidden = !(orders.has(o.id) && o.payment_status !== 'paid');
  $('#spPaid').disabled = $('#spReject').disabled = false;
  $('#shotPanel').showModal();
  try {
    const { shot } = await api(`/api/admin/shots/${o.pay_shot_id}`);
    const r = shot.result || {}, x = r.extracted || {}, ex = r.expected || {};
    const checkOk = Object.fromEntries((r.checks || []).map((c) => [c.key, c.ok]));
    const warns = [...(r.warnings || [])];
    const verdict = o.payment_status === 'paid' ? ['ok', '✓ Payment received', 'You confirmed this payment.']
      : o.payment_status === 'rejected' ? ['bad', '✕ Payment rejected', 'This order was cancelled because the money was not found.']
      : r.pass && !warns.length ? ['ok', '✓ All screenshot checks passed', 'Still check that the money arrived in your UPI app before tapping Payment received.']
      : r.pass ? ['warn', '⚠ Checks passed, but look closely', 'Something about this image is unusual. Check your UPI app carefully.']
      : ['bad', '✕ Screenshot did not pass', esc(r.message || '')];
    $('#spBody').innerHTML = `
      <img class="sp-img" src="${shot.image}" alt="Payment screenshot uploaded by the customer">
      <div class="sp-verdict ${verdict[0]}">${verdict[1]}<small>${verdict[2]}</small></div>
      ${warns.length ? `<ul class="sp-warn">${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      <ul class="sp-fields">
        ${FIELD_ROWS.map(([k, label, got, want]) => {
          const ok = checkOk[k];
          return `<li class="${ok === undefined ? '' : ok ? 'ok' : 'bad'}"><b>${label}</b><i>${ok === undefined ? '' : ok ? '✓' : '✕'}</i>
            <span>Should be</span><em>${esc(want(ex) ?? '')}</em><span>Screenshot shows</span><em>${esc(got(x) || '—')}</em></li>`;
        }).join('')}
      </ul>
      <p class="sp-meta">${esc(o.name)} · ${esc(o.phone)}<br>Uploaded ${new Date(shot.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · text clarity ${x.confidence ?? '?'}%</p>
      <p class="sp-note">A screenshot can be faked. The only real proof is the money in your UPI app or bank account.</p>`;
  } catch (err) { $('#spBody').innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
}
$('#shotPanel').addEventListener('click', (e) => {
  if (e.target === $('#shotPanel') || e.target.closest('[data-close]')) $('#shotPanel').close();
  const img = e.target.closest('.sp-img');
  if (img) img.classList.toggle('zoom');
});
async function decideShot(body, btn) {
  const o = shotOrder;
  $('#spPaid').disabled = $('#spReject').disabled = true;
  try {
    const { order } = await api(`/api/admin/orders/${o.id}`, { method: 'PATCH', body });
    upsert(order); $('#shotPanel').close();
    toast(body.paid ? `#${o.code} marked paid ✓` : `#${o.code} cancelled: payment not received`);
  } catch (err) { toast(err.message, 'error'); $('#spPaid').disabled = $('#spReject').disabled = false; }
}
$('#spPaid').addEventListener('click', (e) => decideShot({ paid: true }, e.target));
$('#spReject').addEventListener('click', (e) => {
  if (confirm(`Reject the payment for #${shotOrder.code}?\n\nOnly do this if the ${money(shotOrder.total)} did not arrive in your UPI app. The order will be cancelled and the customer will be told the payment was not received.`))
    decideShot({ payReject: true }, e.target);
});

// ---------------- settings ----------------
function syncSettingsUI() {
  $('#openSwitch').checked = settings.is_open;
  syncShopState();
  $$('[data-set]').forEach((el) => {
    const v = settings[el.dataset.set];
    if (el.type === 'checkbox') el.checked = v; else if (document.activeElement !== el) el.value = v;
  });
  $$('#closedDays button').forEach((b) => b.classList.toggle('on', (settings.closed_days || []).includes(+b.dataset.day)));
}
// Open / closed right now (switch + opening hours), shown in the header and in Settings
let shopNow = null;
function syncShopState() {
  // the switch shows the shop's own choice; "After hours" = switched on, but outside opening hours
  const open = shopNow ? shopNow.open : settings.is_open;
  $('#openLabel').textContent = !settings.is_open ? 'Closed' : open ? 'Open' : 'After hours';
  $('.shop-open').classList.toggle('closed', !settings.is_open);
  $('.shop-open').classList.toggle('after', settings.is_open && !open);
  $('.shop-open').title = shopNow ? `${shopNow.text}. Switch off to stop taking orders.` : 'Turn off to stop taking new orders';
  if ($('#shopState') && shopNow) {
    $('#shopState').textContent = `${shopNow.open ? '🟢' : '🔴'} Website now: ${shopNow.text}`;
    $('#shopState').classList.toggle('closed', !shopNow.open);
  }
}
async function refreshShopState() {
  try { const r = await api('/api/admin/settings'); shopNow = r.status; printerInfo = r.printer; syncShopState(); syncPrinterUI(); } catch {}
}
function syncPrinterUI() {
  const el = $('#printerState'); if (!el) return;
  const p = printerInfo || {};
  el.className = 'printer-state ' + (p.online && p.ok ? 'ok' : p.online ? 'warn' : 'off');
  el.textContent = !settings.printer_ip ? 'No printer set up. Add its IP address below.'
    : !p.online ? "⚪ Print helper not running. KOT and Bill use this device's print dialog."
    : p.ok ? `🟢 Print helper connected${p.name ? ` on ${p.name}` : ''}. Printer ${settings.printer_ip} is ready.`
    : `🟠 Print helper connected, but: ${p.error || 'the printer is not answering'}`;
  $('#testPrint').disabled = !p.online;
}
async function loadSettings() {
  const r = await api('/api/admin/settings');
  settings = r.settings; shopNow = r.status; printerInfo = r.printer; syncSettingsUI(); syncPrinterUI(); syncPrintMode();
  getStore().catch(() => {}); // ready before a print tap
  $('#rzpStatus').innerHTML = r.razorpay
    ? '<span class="paid-badge">Razorpay on</span> Online card / UPI payments through Razorpay are also available.'
    : 'Razorpay is not connected, so it is hidden from customers.';
  renderTableLinks();
}
async function saveSettings(patch) {
  try { ({ settings, status: shopNow } = await api('/api/admin/settings', { method: 'PUT', body: patch })); syncSettingsUI(); syncPrinterUI(); toast('Settings saved'); }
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
  $$('input[type=number][data-set]:not([data-pr])').forEach((el) => (patch[el.dataset.set] = Math.max(0, +el.value || 0)));
  saveSettings(patch);
});
$('#closedDays').addEventListener('click', (e) => { const b = e.target.closest('[data-day]'); if (b) b.classList.toggle('on'); });
$('#saveHours').addEventListener('click', () => {
  const open_time = $('[data-set=open_time]').value, close_time = $('[data-set=close_time]').value;
  if (!open_time || !close_time) return toast('Enter both opening and closing times.', 'error');
  if (open_time === close_time) return toast('Opening and closing times cannot be the same.', 'error');
  saveSettings({ open_time, close_time, closed_days: $$('#closedDays button.on').map((b) => +b.dataset.day) });
});
$('#savePrinter').addEventListener('click', () => {
  const patch = {};
  $$('[data-pr]').forEach((el) => {
    const k = el.dataset.set;
    patch[k] = k === 'printer_port' ? (+el.value || 9100) : k === 'printer_width' ? +el.value : el.value.trim();
  });
  saveSettings(patch);
});
$('#printMode').addEventListener('change', (e) => { localStorage.setItem('dt_print_mode', e.target.value); syncPrintMode(); });
$('#posWidth').addEventListener('change', (e) => localStorage.setItem('dt_pos_width', e.target.value));
$('#posTest').addEventListener('click', () => rawbtPrint(testTicket(posWidth(), ['Android POS (RawBT)'])));
$('#testPrint').addEventListener('click', async () => {
  try { await api('/api/admin/print', { body: { kind: 'test' } }); toast('Test page sent to the printer'); } catch (err) { toast(err.message, 'error'); }
});
$('#toneSel').value = tone; $('#toneVol').value = Math.round(toneVol * 100);
$('#toneSel').addEventListener('change', (e) => { tone = e.target.value; localStorage.setItem('dt_tone', tone); unlockAudio(); playTone(); });
$('#toneVol').addEventListener('change', (e) => { toneVol = +e.target.value / 100; localStorage.setItem('dt_tone_vol', e.target.value); unlockAudio(); playTone(); });
$('#toneTest').addEventListener('click', () => { unlockAudio(); setTimeout(() => playTone(), 60); });

function renderTableLinks() {
  $('#siteQr').src = '/api/admin/qr?path=/';
  $('#siteUrl').textContent = location.origin.replace(/^https?:\/\//, '');
  $('#qrWarn').hidden = !/^(localhost|127\.|\[::1\])/.test(location.hostname);
  $('#qrPng').href = '/api/admin/qr?path=/&format=png&download=1';
  $('#qrPoster').href = '/admin/qr';
}

// ---------------- phone alerts (push) ----------------
function syncPushUI(state) {
  pushState = state;
  const msg = {
    on: '✓ Alerts are on for this device.',
    default: 'Alerts are off on this device.',
    denied: 'Alerts are blocked. Allow notifications for this site in your browser settings, then reload.',
    unsupported: 'This browser cannot show alerts. Try Chrome on Android or a computer.',
    error: `Could not turn on alerts: ${pushError || 'unknown problem'}. Tap "Turn on" to try again.`,
  };
  if (state === 'unsupported' && iosNeedsInstall()) $('#pushStatus').innerHTML = `<b>On iPhone, alerts work only from the Home Screen app:</b>${iosHelpHTML('Turn on alerts here')}`;
  else $('#pushStatus').textContent = msg[state] || '';
  $('#pushBtn').hidden = ['on', 'unsupported', 'denied'].includes(state);
  $('#pushTest').hidden = state !== 'on';
  syncBanners();
  const ab = $('#alertBtn');
  ab.classList.toggle('off', state !== 'on');
  ab.innerHTML = state === 'on' ? '📲<span class="sm-hide"> Alerts on</span>' : '📵<span class="sm-hide"> Alerts off</span>';
}
let pushError = '';
function pushFailed(err) { pushError = err?.message || String(err); syncPushUI('error'); toast(pushError, 'error'); }
async function turnOnPush() {
  try {
    const st = await enablePush('/api/admin/push', true);
    syncPushUI(st);
    if (st === 'on') toast('Alerts are on for this device ✓');
    if (st === 'denied') toast('Notifications are blocked for this site. Allow them in the browser settings.', 'error');
  } catch (err) { pushFailed(err); }
}
$('#pushBtn').addEventListener('click', turnOnPush);
$('#pushBanner').addEventListener('click', () => {
  if (iosNeedsInstall()) { $('[data-tab=settings]').click(); $('#pushStatus').scrollIntoView({ block: 'center' }); }
  else turnOnPush();
});
$('#alertBtn').addEventListener('click', () => {
  if (pushState === 'on') { $('[data-tab=settings]').click(); toast('Alerts are on. Use "Send a test alert" to check.'); }
  else if (pushState === 'default' || pushState === 'error') turnOnPush();
  else { $('[data-tab=settings]').click(); }
});
$('#pushTest').addEventListener('click', async () => {
  try { await api('/api/admin/push/test', { body: {} }); toast('Test alert sent. It should appear in a few seconds.'); }
  catch (err) { toast(err.message, 'error'); }
});
$('#autoKot').addEventListener('change', (e) => localStorage.setItem('dt_autokot', e.target.checked ? '1' : '0'));

// ---------------- boot ----------------
async function start() {
  $('#login').hidden = true; $('#app').hidden = false;
  syncSoundBtn(); syncPushUI(pushSupported() ? (Notification.permission === 'denied' ? 'denied' : 'default') : 'unsupported');
  $('#autoKot').checked = autoKot();
  if (!audio || audio.state !== 'running') $('#soundBanner').hidden = !soundOn;
  syncBanners();
  enablePush('/api/admin/push', false).then(syncPushUI).catch(pushFailed);
  await loadSettings().catch(() => {});
  connect();
  // keep the waiting times fresh, and re-ring while new orders are waiting
  clearInterval(tickTimer); clearInterval(ringTimer);
  tickTimer = setInterval(() => $$('.o-time').forEach((el) => {
    el.className = `o-time w-${waitCls(+el.dataset.t)}`;
    el.lastChild.textContent = ago(+el.dataset.t);
  }), 20_000);
  ringTimer = setInterval(() => { if ([...orders.values()].some((o) => o.status === 'new')) chime(); }, 10_000);
  setInterval(refreshShopState, 60_000); // opening hours change the state without any click
}

(async () => {
  const { admin } = await fetch('/api/admin/me').then((r) => r.json());
  admin ? start() : showLogin();
})();

$('#newPrinterKey')?.addEventListener('click', async () => {
  if (!confirm('Make a new printer setup file? The one on the shop computer stops working until you download and open the new one there.')) return;
  try { await api('/api/admin/printer/new-key', { body: {} }); toast('Done. Download the printer setup again on the shop computer.'); }
  catch (e) { toast(e.message, 'error'); }
});
