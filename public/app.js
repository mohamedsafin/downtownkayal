import { $, $$, esc, money, api, toast, rememberOrder, recentOrders, payOnline, enablePush, pushSupported } from './common.js';

const params = new URLSearchParams(location.search);
// old table QR codes (?table=3) just start a dine-in order; table numbers are no longer asked
const FROM_TABLE = params.has('table');
// ?edit=<order token>: change an order already placed (the cart is filled from it and saved back to it)
const EDIT = (params.get('edit') || '').replace(/[^\w-]/g, '').slice(0, 40);

const state = {
  menu: [], settings: {}, store: {}, payments: {},
  items: new Map(), // id -> item (with category)
  cart: EDIT ? {} : load('dt_cart', {}), // "id:variant" -> qty
  edit: null, // { token, code, phone } while editing a placed order
  type: FROM_TABLE ? 'dinein' : load('dt_type', 'takeaway'),
  payment: 'online',
  vegOnly: false, query: '',
};

function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
function save(k, v) { localStorage.setItem(k, JSON.stringify(v)); }

// ---------------- data ----------------
async function fetchMenu() {
  const data = await api('/api/menu');
  Object.assign(state, { menu: data.menu, settings: data.settings, store: data.store, payments: data.payments });
  state.items.clear();
  for (const c of data.menu) for (const i of c.items) state.items.set(i.id, { ...i, cat: c });
  // drop cart lines that no longer exist
  for (const key of Object.keys(state.cart)) {
    const [id, v] = key.split(':').map(Number);
    if (!state.items.get(id)?.variants[v]) delete state.cart[key];
  }
  if (state.type === 'delivery' && !state.settings.delivery_enabled && !state.edit) state.type = 'takeaway';
}

// ---------------- cart helpers ----------------
const lines = () => Object.entries(state.cart).map(([key, qty]) => {
  const [id, v] = key.split(':').map(Number);
  const item = state.items.get(id);
  return { key, qty, item, variant: item.variants[v], unit: item.variants[v].price * 100 };
});
const itemQty = (id) => Object.entries(state.cart).reduce((a, [k, q]) => (k.startsWith(id + ':') ? a + q : a), 0);

function setQty(key, qty) {
  if (qty <= 0) delete state.cart[key]; else state.cart[key] = Math.min(qty, 30);
  if (!state.edit) save('dt_cart', state.cart); // an edit never touches the saved cart
  renderActions(); renderCart();
}

function bill() {
  const s = state.settings;
  const subtotal = lines().reduce((a, l) => a + l.unit * l.qty, 0);
  const feeFree = lines().length > 0 && lines().every((l) => l.item.no_delivery_fee);
  const delivery = state.type === 'delivery' && !feeFree && subtotal < s.free_delivery_above * 100 ? s.delivery_fee * 100 : 0;
  const gst = Math.round((subtotal * s.gst_percent) / 100);
  return { subtotal, delivery, gst, total: subtotal + delivery + gst, feeFree };
}

// ---------------- render: header / modes ----------------
function renderStatus() {
  const pill = $('#statusPill');
  const st = state.settings.status || { open: state.settings.is_open, text: state.settings.is_open ? 'Open now' : 'Closed' };
  pill.textContent = st.text;
  pill.classList.toggle('closed', !st.open);
  $$('[data-hours]').forEach((el) => (el.textContent = st.hoursText || ''));
  $$('[data-opens]').forEach((el) => (el.textContent = (st.hoursText || '').split(' – ')[0] || el.textContent));
  const recent = recentOrders().find((o) => Date.now() - o.at < 12 * 3600_000);
  $('#trackBtn').hidden = !recent;
  if (recent) $('#trackBtn').href = `/track?o=${recent.token}`;
  $('#callBtn').href = `tel:${state.store.phone}`;

  $$('.mode').forEach((b) => {
    b.classList.toggle('active', b.dataset.type === state.type);
    b.disabled = b.dataset.type === 'delivery' && !state.settings.delivery_enabled;
    if (b.disabled) b.querySelector('small').textContent = 'Paused right now';
  });
}

function setType(t) {
  if (t === 'delivery' && !state.settings.delivery_enabled) return;
  state.type = t;
  if (!state.edit) save('dt_type', t);
  renderStatus(); syncCheckoutFields(); renderCart();
}

// ---------------- render: menu ----------------
const photo = (i, eager = false) => i.image ? `<img src="${esc(i.image)}" alt="${esc(i.name)}" loading="${eager ? 'eager' : 'lazy'}" decoding="async">` : '';
const fromPrice = (i) => Math.min(...i.variants.map((v) => v.price)) * 100;

function itemCard(i, cat) {
  const multi = i.variants.length > 1;
  return `
  <article class="item ${i.available ? '' : 'soldout'}" data-open="${i.id}">
    <div class="photo">${photo(i) || cat.icon}
      <span class="vbadge" title="${i.veg ? 'Veg' : 'Non-veg'}"><span class="vmark ${i.veg ? '' : 'nv'}"></span></span>
      ${i.tag ? `<span class="tag">${esc(i.tag)}</span>` : ''}
    </div>
    <div class="item-body">
      <h3>${esc(i.name)}</h3>
      ${i.description ? `<p class="desc">${esc(i.description)}</p>` : ''}
      <div class="item-foot">
        <div class="price">${multi ? `<small>${i.variants.length} sizes, from</small>` : ''}${money(fromPrice(i))}</div>
        <div class="act" data-id="${i.id}"></div>
      </div>
    </div>
  </article>`;
}

function actionHTML(i) {
  if (!i.available) return `<button class="add-btn" disabled>Sold out</button>`;
  const q = itemQty(i.id);
  if (i.variants.length > 1) {
    return q ? `<div class="stepper"><button data-open="${i.id}" aria-label="Change">−</button><span>${q}</span><button data-open="${i.id}" aria-label="Add more">+</button></div>`
             : `<button class="add-btn" data-open="${i.id}">Add +</button>`;
  }
  const key = `${i.id}:0`;
  return q ? `<div class="stepper"><button data-dec="${key}" aria-label="Remove one">−</button><span>${q}</span><button data-inc="${key}" aria-label="Add one">+</button></div>`
           : `<button class="add-btn" data-inc="${key}">Add</button>`;
}

function renderFeatured() {
  const picks = [...state.items.values()].filter((i) => i.tag && i.available && i.image);
  $('#featured').hidden = !picks.length;
  $('#rail').innerHTML = picks.map((i) => `
    <button class="feat" data-open="${i.id}">
      ${photo(i)}
      <span class="tag">${esc(i.tag)}</span>
      <div class="feat-body">
        <h3>${esc(i.name)}</h3>
        <p>${esc(i.description || '')}</p>
        <div class="feat-foot"><b>${i.variants.length > 1 ? 'from ' : ''}${money(fromPrice(i))}</b><span class="plus">+</span></div>
      </div>
    </button>`).join('');
}

function renderMenu() {
  const q = state.query.toLowerCase();
  let html = '', chips = '', dessertShown = false;
  for (const cat of state.menu) {
    const its = cat.items.filter((i) => (!state.vegOnly || i.veg) &&
      (!q || i.name.toLowerCase().includes(q) || cat.name.toLowerCase().includes(q) || (i.description || '').toLowerCase().includes(q)));
    if (!its.length) continue;
    if (cat.theme === 'dessert' && !dessertShown && !q) {
      dessertShown = true;
      const img = state.menu.find((c) => c.id === 'sundae')?.items.find((x) => x.image)?.image;
      html += `<div class="dessert-divider"><div><h2>Save room for dessert</h2><p>Sundaes, ice creams, thick shakes and mojitos</p></div>${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ''}</div>`;
    }
    const chipImg = its.find((x) => x.image)?.image;
    chips += `<button class="chip" data-cat="${cat.id}">${chipImg ? `<img src="${esc(chipImg)}" alt="" loading="lazy">` : cat.icon} ${esc(cat.name)}</button>`;
    html += `<section class="section ${cat.theme}" id="cat-${cat.id}">
      <div class="section-head"><h2>${esc(cat.name)}</h2><span class="count">${its.length} items</span></div>
      <div class="grid">${its.map((i) => itemCard(i, cat)).join('')}</div></section>`;
  }
  $('#menu').innerHTML = html || `<div class="empty-state"><div>🔍</div>No dishes match “${esc(state.query)}”.</div>`;
  $('#chips').innerHTML = chips;
  renderActions();
  observeSections();
}

function renderActions() {
  $$('#menu .act').forEach((el) => { el.innerHTML = actionHTML(state.items.get(+el.dataset.id)); });
}

let spy;
function observeSections() {
  spy?.disconnect();
  let current = '';
  spy = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      const id = e.target.id.slice(4);
      if (id === current) continue;
      current = id;
      $$('.chip').forEach((c) => c.classList.toggle('active', c.dataset.cat === id));
      // Only scroll the chip row sideways. scrollIntoView() would also move the page and fight the user's scroll.
      const chip = $(`.chip[data-cat="${id}"]`), row = $('#chips');
      if (chip) row.scrollTo({ left: chip.offsetLeft - row.clientWidth / 2 + chip.clientWidth / 2, behavior: 'smooth' });
    }
  }, { rootMargin: '-160px 0px -65% 0px' });
  $$('#menu .section').forEach((s) => spy.observe(s));
}

// ---------------- dish detail sheet ----------------
function openDetail(id) {
  const i = state.items.get(id);
  if (!i) return;
  const dlg = $('#detail');
  let v = 0, qty = 1;
  const draw = () => {
    const inCart = itemQty(i.id);
    const unit = i.variants[v].price * 100;
    dlg.innerHTML = `
      <div class="detail-scroll">
        <div class="detail-photo">${photo(i, true) || i.cat.icon}<button class="x" data-x aria-label="Close">✕</button></div>
        <div class="detail-info">
          <div class="meta"><span class="vmark ${i.veg ? '' : 'nv'}"></span>${i.veg ? 'Vegetarian' : 'Non-vegetarian'} · ${esc(i.cat.name)}
            ${i.tag ? `<span class="tag" style="margin-left:auto">${esc(i.tag)}</span>` : ''}</div>
          <h2>${esc(i.name)}</h2>
          <p>${esc(i.description || '')}</p>
          ${i.variants.length > 1 ? `<div class="block-title">Choose your size</div><div class="sizes">
            ${i.variants.map((x, idx) => `<label class="size"><input type="radio" name="size" value="${idx}" ${idx === v ? 'checked' : ''}><span>${esc(x.label)}</span><b>${money(x.price * 100)}</b></label>`).join('')}
          </div>` : ''}
          ${inCart ? `<div class="in-cart-note">✓ ${inCart} already in your order</div>` : ''}
          ${!i.available ? `<p class="hint">Sold out right now. Please check back soon.</p>` : ''}
        </div>
      </div>
      <div class="detail-foot">
        <div class="stepper lg"><button data-q="-1" aria-label="Less">−</button><span>${qty}</span><button data-q="1" aria-label="More">+</button></div>
        <button class="btn btn-primary" data-add ${i.available ? '' : 'disabled'}><span>Add to order</span><span>${money(unit * qty)}</span></button>
      </div>`;
  };
  draw();
  dlg.onclick = (e) => {
    e.stopPropagation();
    if (e.target === dlg || e.target.closest('[data-x]')) return dlg.close();
    const qb = e.target.closest('[data-q]');
    if (qb) { qty = Math.min(30, Math.max(1, qty + Number(qb.dataset.q))); return draw(); }
    if (e.target.closest('[data-add]')) {
      const key = `${i.id}:${v}`;
      setQty(key, (state.cart[key] || 0) + qty);
      dlg.close();
      toast(`Added ${qty} × ${i.name}${i.variants[v].label ? ` (${i.variants[v].label})` : ''}`);
    }
  };
  dlg.onchange = (e) => { if (e.target.name === 'size') { v = +e.target.value; draw(); } };
  dlg.showModal();
}

// ---------------- cart / checkout ----------------
const customer = load('dt_customer', { name: '', phone: '', address: '' });

function renderCart() {
  const ls = lines();
  const count = ls.reduce((a, l) => a + l.qty, 0);
  const b = bill();
  const scroll = $('#cartScroll');

  if (!ls.length) {
    scroll.innerHTML = state.edit
      ? `<div class="cart-empty"><div>🛒</div>Your order needs at least one item.<br>To cancel the whole order, please <a href="tel:${esc(state.store.phone)}">call us</a>.</div>`
      : `<div class="cart-empty"><div>🛒</div>Your cart is empty.<br>Add something tasty!</div>`;
    $('#cartFoot').hidden = true;
    $('#cartBar').classList.remove('show');
    checkoutBuilt = false;
    return;
  }
  if (!checkoutBuilt) buildCheckout();
  payMethods();
  $('#lines').innerHTML = ls.map((l) => `
    <div class="line">${l.item.image ? `<img class="line-thumb" src="${esc(l.item.image)}" alt="">` : `<span class="vmark ${l.item.veg ? '' : 'nv'}"></span>`}
      <div class="line-name">${esc(l.item.name)}${l.variant.label ? `<small>${esc(l.variant.label)}</small>` : ''}</div>
      <div class="stepper sm"><button data-dec="${l.key}">−</button><span>${l.qty}</span><button data-inc="${l.key}">+</button></div>
      <div class="line-total">${money(l.unit * l.qty)}</div></div>`).join('');

  const s = state.settings;
  let hint = '';
  if (state.type === 'delivery') {
    if (!b.feeFree && b.subtotal < s.min_delivery_order * 100) hint = `Add ${money(s.min_delivery_order * 100 - b.subtotal)} more for delivery (minimum ${money(s.min_delivery_order * 100)}).`;
    else if (b.delivery) hint = `Add ${money(s.free_delivery_above * 100 - b.subtotal)} more for free delivery.`;
  }
  const isOpen = s.status ? s.status.open : s.is_open;
  const blocked = (!isOpen && !state.edit) || (state.type === 'delivery' && !b.feeFree && b.subtotal < s.min_delivery_order * 100);
  const foot = $('#cartFoot');
  foot.hidden = false;
  foot.innerHTML = `
    <div class="bill">
      <div><span>Item total</span><span>${money(b.subtotal)}</span></div>
      ${state.type === 'delivery' ? `<div><span>Delivery fee</span><span class="${b.delivery ? '' : 'free'}">${b.delivery ? money(b.delivery) : 'Free'}</span></div>` : ''}
      ${s.gst_percent ? `<div><span>GST (${s.gst_percent}%)</span><span>${money(b.gst)}</span></div>` : ''}
      <div class="total"><span>To pay</span><span>${money(b.total)}</span></div>
    </div>
    <p class="bill-note">Items ${money(b.subtotal)}${state.type === 'delivery' ? ` + delivery ${b.delivery ? money(b.delivery) : 'free'}` : ''}${s.gst_percent ? ` + GST ${money(b.gst)}` : ''}</p>
    ${hint ? `<p class="hint">${hint}</p>` : ''}
    ${!isOpen && !state.edit ? `<p class="hint">We're not taking orders right now. ${esc(s.status?.text || '')}${s.status?.hoursText ? ` (hours ${esc(s.status.hoursText)})` : ''}.</p>` : ''}
    ${state.edit && state.edit.total !== b.total ? `<p class="hint">Was ${money(state.edit.total)}. ${state.payment === 'upi' ? 'Pay the new total and upload that screenshot.' : ''}</p>` : ''}
    <button class="btn btn-primary btn-block place-btn" id="placeBtn" ${blocked ? 'disabled' : ''}>
      <span>${state.edit ? `Save changes to ${esc(state.edit.code)}` : state.payment === 'cash' ? 'Place order' : 'Continue to payment'}</span><span>${money(b.total)} →</span>
    </button>`;
  $('#placeBtn').onclick = placeOrder;

  $('#barCount').textContent = `${count} item${count > 1 ? 's' : ''} · ${money(b.subtotal)}`;
  $('#cartBar small').textContent = state.edit ? `Tap to save changes to ${state.edit.code}` : state.type === 'delivery' && s.free_delivery_above ? `Free delivery above ${money(s.free_delivery_above * 100)}` : 'Tap to review and pay';
  $('#cartBar').classList.add('show');
}

// Payment options for the chosen order type (decided by the server, per the shop's cash settings).
function payMethods() {
  const m = state.payments.byType?.[state.type] || ['upi'];
  if (!m.includes(state.payment)) state.payment = m[0];
  return m;
}

let checkoutBuilt = false;
function buildCheckout() {
  checkoutBuilt = true;
  const cashLabel = { delivery: 'Cash on delivery', takeaway: 'Pay at counter', dinein: 'Pay at counter' };
  $('#cartScroll').innerHTML = `
    <div id="lines"></div>
    <div class="block-title">How do you want it?</div>
    <div class="seg" id="seg">
      <button data-type="delivery" ${state.settings.delivery_enabled ? '' : 'disabled'}>🛵 Delivery</button>
      <button data-type="takeaway">🛍️ Takeaway</button>
      <button data-type="dinein">🍽️ Dine-in</button>
    </div>
    <div class="block-title">Your details</div>
    <label class="field"><span>Name</span><input id="fName" autocomplete="name" autocapitalize="words" enterkeyhint="next" maxlength="60" value="${esc(customer.name)}"></label>
    <label class="field"><span>Mobile number</span><div class="phone-wrap"><b>+91</b><input id="fPhone" type="tel" inputmode="numeric" enterkeyhint="next" autocomplete="tel-national" maxlength="10" value="${esc(customer.phone)}" placeholder="${state.edit ? `Leave empty to keep ${esc(state.edit.phone || 'the same number')}` : '10-digit number'}"></div></label>
    <label class="field" data-for="delivery"><span>Delivery address</span><textarea id="fAddress" rows="2" maxlength="300" placeholder="House / street / landmark, Kayalpattinam">${esc(customer.address)}</textarea></label>
    <label class="field"><span>Cooking notes (optional)</span><input id="fNotes" maxlength="300" value="${esc(customer.notes || '')}" placeholder="Less spicy, extra sauce…"></label>
    <div class="block-title">Payment</div>
    <div class="pay-opts" id="payOpts"></div>`;
  syncCheckoutFields();
}

function renderPayOpts() {
  const cashLabel = { delivery: 'Cash on delivery', takeaway: 'Pay at counter', dinein: 'Pay at counter' };
  const m = payMethods();
  $('#payOpts').innerHTML = `
      ${m.includes('upi') ? `<label class="pay-opt"><input type="radio" name="pay" value="upi" ${state.payment === 'upi' ? 'checked' : ''}><div><b>GPay / UPI</b><small>Pay, then upload the payment screenshot to confirm your order</small></div><span class="pay-ico gpay">UPI</span></label>` : ''}
      ${m.includes('online') ? `<label class="pay-opt"><input type="radio" name="pay" value="online" ${state.payment === 'online' ? 'checked' : ''}><div><b>Pay online</b><small>UPI · GPay · PhonePe · Cards${state.payments.demo ? ' (demo)' : ''}</small></div><span class="pay-ico">⚡</span></label>` : ''}
      ${m.includes('cash') ? `<label class="pay-opt"><input type="radio" name="pay" value="cash" ${state.payment === 'cash' ? 'checked' : ''}><div><b>${cashLabel[state.type]}</b><small>${state.type === 'delivery' ? 'Pay the delivery person in cash' : 'Pay when you get your food'}</small></div><span class="pay-ico">💵</span></label>` : ''}
      ${!m.includes('cash') ? `<p class="pay-note">${state.type === 'delivery' ? 'Delivery' : state.type === 'takeaway' ? 'Takeaway' : 'Dine-in'} orders are paid by UPI before we start cooking.</p>` : ''}`;
}

function syncCheckoutFields() {
  if (!checkoutBuilt) return;
  $$('#seg button').forEach((b) => b.classList.toggle('active', b.dataset.type === state.type));
  $$('[data-for]').forEach((f) => (f.hidden = f.dataset.for !== state.type));
  renderPayOpts();
}

async function placeOrder() {
  const v = (id) => $(id)?.value.trim() || '';
  const body = {
    type: state.type, payment: state.payment,
    name: v('#fName'), phone: v('#fPhone'), address: v('#fAddress'), notes: v('#fNotes'),
    items: Object.entries(state.cart).map(([k, qty]) => { const [id, vi] = k.split(':').map(Number); return { id, v: vi, qty }; }),
  };
  if (!body.name) return focusErr('#fName', 'Please enter your name');
  if (!(state.edit && !body.phone) && !/^[6-9]\d{9}$/.test(body.phone)) return focusErr('#fPhone', 'Enter a valid 10-digit mobile number');
  if (state.type === 'delivery' && body.address.length < 10) return focusErr('#fAddress', 'Please enter your full address');
  save('dt_customer', { name: body.name, phone: body.phone || customer.phone, address: body.address || customer.address });

  const btn = $('#placeBtn');
  if (state.edit) {
    btn.disabled = true; btn.firstElementChild.textContent = 'Saving…';
    try {
      await api(`/api/orders/${encodeURIComponent(state.edit.token)}`, { method: 'PUT', body });
      location.href = `/track?o=${state.edit.token}`;
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false; btn.firstElementChild.textContent = 'Try again';
    }
    return;
  }
  btn.disabled = true; btn.firstElementChild.textContent = 'Placing order…';
  // ask now, while the tap still counts: browsers only show the "Allow notifications?" prompt after a tap
  const perm = pushSupported() && Notification.permission === 'default' ? Notification.requestPermission().catch(() => 'default') : null;
  try {
    const r = await api('/api/orders', { body });
    rememberOrder(r.token, r.code);
    state.cart = {}; save('dt_cart', {});
    // wait for the answer to the prompt, but never more than 10 s (an ignored prompt must not block the order page)
    const answer = perm ? await Promise.race([perm, new Promise((z) => setTimeout(() => z('default'), 10000))]) : pushSupported() && Notification.permission;
    if (answer === 'granted') {
      // register this phone for this order's updates (don't hold the customer up for more than 4 s)
      await Promise.race([enablePush(`/api/orders/${encodeURIComponent(r.token)}/push`, false).catch(() => {}), new Promise((z) => setTimeout(z, 4000))]);
    }
    if (r.status === 'pending_payment' && state.payment === 'online') {
      try { await payOnline(r.token); } catch (e) { toast(e.message, 'error'); }
    }
    location.href = `/track?o=${r.token}`;
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false; btn.firstElementChild.textContent = 'Try again';
  }
}
function focusErr(sel, msg) { toast(msg, 'error'); $(sel)?.focus(); }

// ---------------- events ----------------
document.addEventListener('click', (e) => {
  // the innermost button wins; otherwise a click anywhere on a dish card opens its detail sheet
  const b = e.target.closest('button, .chip') || e.target.closest('[data-open]');
  if (!b) return;
  if (b.dataset.inc) setQty(b.dataset.inc, (state.cart[b.dataset.inc] || 0) + 1);
  else if (b.dataset.dec) setQty(b.dataset.dec, (state.cart[b.dataset.dec] || 0) - 1);
  else if (b.dataset.open) openDetail(+b.dataset.open);
  else if (b.dataset.type) setType(b.dataset.type);
  else if (b.dataset.cat) $(`#cat-${b.dataset.cat}`)?.scrollIntoView({ behavior: 'smooth' });
});
$('#cart').addEventListener('change', (e) => {
  if (e.target.name === 'pay') { state.payment = e.target.value; renderCart(); }
});
$('#search').addEventListener('input', (e) => { state.query = e.target.value.trim(); renderMenu(); });
$('#vegToggle').addEventListener('click', (e) => {
  state.vegOnly = !state.vegOnly;
  e.currentTarget.classList.toggle('on', state.vegOnly);
  renderMenu();
});
const openCart = (on) => document.body.classList.toggle('cart-open', on);
$('#cartBar').addEventListener('click', () => openCart(true));
$('#cartClose').addEventListener('click', () => openCart(false));
$('#backdrop').addEventListener('click', () => openCart(false));
let scrolled = false;
addEventListener('scroll', () => {
  const s = scrollY > 10;
  if (s !== scrolled) { scrolled = s; $('#topbar').classList.toggle('scrolled', s); }
}, { passive: true });

// Fill the cart and the form from the order being edited
async function startEdit() {
  const { order: o, editable } = await api(`/api/orders/${encodeURIComponent(EDIT)}`);
  if (!editable) {
    toast('The kitchen already has this order, so it cannot be changed here. Please call us.', 'error');
    setTimeout(() => (location.href = `/track?o=${EDIT}`), 2500);
    return;
  }
  let missing = 0;
  for (const l of o.items) {
    const item = state.items.get(l.id);
    const v = item ? item.variants.findIndex((x) => (x.label || '') === (l.variant || '')) : -1;
    if (v < 0) { missing++; continue; }
    const key = `${l.id}:${v}`;
    state.cart[key] = Math.min(30, (state.cart[key] || 0) + l.qty);
  }
  if (missing) toast(`${missing} item${missing > 1 ? 's are' : ' is'} no longer on the menu and was removed.`, 'error');
  const last4 = (o.phone || '').slice(-4);
  state.edit = { token: EDIT, code: o.code, total: o.total, type: o.type, phone: o.phone };
  state.type = o.type; state.payment = o.payment_method;
  Object.assign(customer, {
    name: o.name, address: o.address || customer.address, notes: o.notes || '',
    phone: customer.phone && customer.phone.endsWith(last4) ? customer.phone : '',
  });
  $('#editBanner').hidden = false;
  $('#editCode').textContent = '#' + o.code;
  $('#editCancel').href = `/track?o=${EDIT}`;
  $('#modes').hidden = false;
  checkoutBuilt = false;
  openCart(true);
}

// ---------------- boot ----------------
(async () => {
  try {
    await fetchMenu();
    if (EDIT) await startEdit().catch((e) => toast(e.message, 'error'));
    renderStatus(); renderFeatured(); renderMenu(); renderCart();
  } catch (e) {
    $('#menu').innerHTML = `<div class="empty-state"><div>⚠️</div>${esc(e.message)}</div>`;
  }
  // keep open/closed status and sold-out items fresh
  setInterval(async () => {
    try { await fetchMenu(); renderStatus(); renderActions(); renderCart(); } catch {}
  }, 60_000);
})();
