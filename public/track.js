import { $, esc, money, api, toast, recentOrders, payOnline, enablePush, pushSupported, chime } from './common.js';
import { billHTML, printReceipt } from './receipt.js';

const token = new URLSearchParams(location.search).get('o');
let timer, last = '', lastStatus = '';
const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const isAndroid = /Android/i.test(navigator.userAgent);
// Link that opens Google Pay itself (not the "choose an app" list), with the amount filled in
function gpayLink(upiLink) {
  const q = upiLink.split('?')[1];
  if (isAndroid) return `intent://pay?${q}#Intent;scheme=upi;package=com.google.android.apps.nbu.paisa.user;end`;
  return `gpay://upi/pay?${q}`; // iPhone
}
const payName = { online: 'Online', upi: 'GPay / UPI' };

const finalWord = { delivery: 'Delivered', takeaway: 'Picked up', dinein: 'Served' };
const typeLabel = { delivery: '🛵 Delivery', takeaway: '🛍️ Takeaway', dinein: '🍽️ Dine-in' };

function headline(o) {
  switch (o.status) {
    case 'pending_payment': return o.payment_method === 'upi'
      ? ['Complete your payment', `Pay ${money(o.total)} by UPI, then enter the transaction ID. Your order is confirmed only after that.`, 'pending']
      : ['Payment pending', 'Complete payment to send your order to the kitchen.', 'pending'];
    case 'new': return ['Order received!', 'The kitchen will confirm it in a moment.', ''];
    case 'preparing': return ['Cooking now 🔥', 'Your food is being freshly prepared.', ''];
    case 'ready': return o.type === 'delivery' ? ['Packed & ready', 'Waiting for the delivery rider.', '']
      : o.type === 'dinein' ? ['Coming to your table', 'Your order is ready.', ''] : ['Ready for pickup!', 'Show this order number at the counter.', ''];
    case 'out_for_delivery': return ['On the way 🛵', 'Your order is out for delivery.', ''];
    case 'completed': return [`${finalWord[o.type]} ✓`, 'Thanks for ordering from Down Town. Enjoy!', 'done'];
    case 'cancelled': return ['Order cancelled', 'Sorry! Please call us if you have any questions.', 'cancel'];
  }
  return [o.status, '', ''];
}

function steps(o) {
  const s = [
    ['new', 'Order placed', 'We have your order'],
    ['preparing', 'Preparing', 'Fresh in the kitchen'],
    ['ready', o.type === 'takeaway' ? 'Ready for pickup' : 'Ready', o.type === 'takeaway' ? 'Collect at the counter' : 'Packed and ready'],
  ];
  if (o.type === 'delivery') s.push(['out_for_delivery', 'Out for delivery', 'Rider is on the way']);
  s.push(['completed', finalWord[o.type], 'Enjoy your meal']);
  const idx = s.findIndex(([k]) => k === o.status);
  return `<ol class="steps">${s.map(([, t, sub], i) => {
    const cls = o.status === 'completed' || i < idx ? 'done' : i === idx ? 'current' : '';
    return `<li class="${cls}">${t}<small>${sub}</small></li>`;
  }).join('')}</ol>`;
}

let cashOk = false;
function render(o, store, upi) {
  const [h, p, cls] = headline(o);
  const time = new Date(o.created_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  $('#root').innerHTML = `
    <section class="track-hero ${cls}">
      <div class="code">Order ${esc(o.code)}, ${time}</div>
      <h1>${h}</h1><p>${p}</p>
    </section>
    ${o.status === 'pending_payment' && upi ? upiPanel(o, upi) : ''}
    ${o.status === 'pending_payment' && !upi ? `
      <div class="panel">
        <button class="btn btn-primary btn-block" id="payBtn">Pay ${money(o.total)} now</button>
        ${cashOk ? `<button class="btn btn-ghost btn-block" id="cashBtn">${o.type === 'delivery' ? 'Pay cash on delivery instead' : 'Pay at the counter instead'}</button>` : ''}
      </div>` : ''}
    ${['pending_payment', 'cancelled'].includes(o.status) ? '' : steps(o)}
    ${['pending_payment', 'cancelled', 'completed'].includes(o.status) ? '' : notifyPanel()}
    <div class="panel">
      <h3>Order details</h3>
      <div class="kv"><span>Type</span><span>${typeLabel[o.type]}${o.table_no ? ` · Table ${esc(o.table_no)}` : ''}</span></div>
      <div class="kv"><span>Name</span><span>${esc(o.name)}</span></div>
      ${o.address ? `<div class="kv"><span>Address</span><span style="text-align:right">${esc(o.address)}</span></div>` : ''}
      <div class="kv"><span>Payment</span><span>${payName[o.payment_method] || (o.type === 'delivery' ? 'Cash on delivery' : 'At counter')}
        <span class="paid-badge ${o.payment_status === 'paid' ? '' : 'unpaid'}">${o.payment_status === 'paid' ? 'Paid' : o.payment_method === 'upi' && o.status !== 'pending_payment' ? 'Checking' : 'Unpaid'}</span></span></div>
      ${o.items.map((l) => `<div class="line"><span class="vmark ${l.veg ? '' : 'nv'}"></span>
        <div class="line-name">${l.qty} × ${esc(l.name)}${l.variant ? `<small>${esc(l.variant)}</small>` : ''}</div>
        <div class="line-total">${money(l.price * l.qty)}</div></div>`).join('')}
      <div class="bill" style="margin-top:10px">
        <div><span>Item total</span><span>${money(o.subtotal)}</span></div>
        ${o.type === 'delivery' ? `<div><span>Delivery fee</span><span>${o.delivery_fee ? money(o.delivery_fee) : 'FREE'}</span></div>` : ''}
        ${o.gst ? `<div><span>GST</span><span>${money(o.gst)}</span></div>` : ""}
        <div class="total"><span>Total</span><span>${money(o.total)}</span></div>
      </div>
      ${o.notes ? `<p class="muted" style="font-weight:600;font-size:13px">Note: ${esc(o.notes)}</p>` : ''}
      ${o.status === 'pending_payment' ? '' : `<button class="btn btn-outline btn-block" id="billBtn" style="margin-top:14px">🧾 View bill</button>`}
    </div>
    <div class="panel" style="display:flex;gap:10px">
      <a class="btn btn-outline" style="flex:1" href="tel:${esc(store.phone)}">📞 Call us</a>
      <a class="btn btn-primary" style="flex:1" href="/">Order more</a>
    </div>`;

  $('#notifyBtn')?.addEventListener('click', async () => {
    try { pushState = await enablePush(`/api/orders/${encodeURIComponent(token)}/push`, true); }
    catch { pushState = 'error'; }
    if (pushState === 'on') toast('Done! We\'ll notify you when your order is ready.');
    render(o, store, upi);
  });
  $('#billBtn')?.addEventListener('click', () => showBill(o, store));

  $('#payBtn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { if (await payOnline(token)) toast('Payment successful!'); } catch (err) { toast(err.message, 'error'); }
    e.target.disabled = false; refresh();
  });
  $('#copyUpi')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(upi.id); toast('UPI ID copied'); } catch { toast(upi.id); }
  });
  $('#upiRef')?.addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 12);
    $('#upiDone').disabled = e.target.value.length !== 12;
  });
  $('#upiDone')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await api(`/api/orders/${token}/upi-done`, { body: { ref: $('#upiRef').value } });
      toast('Order confirmed! It is with the kitchen now.'); refresh();
    } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
  });
  $('#cashBtn')?.addEventListener('click', async () => {
    try { await api(`/api/orders/${token}/pay-cash`, { body: {} }); refresh(); } catch (err) { toast(err.message, 'error'); }
  });
}

function upiPanel(o, upi) {
  return `<div class="panel upi-pay">
    <div class="pay-step"><span class="n">1</span><div><b>Pay ${money(o.total)}</b><small>to ${esc(upi.name)}</small></div></div>
    ${isMobile ? `<a class="btn btn-primary btn-block upi-btn" href="${esc(gpayLink(upi.link))}"><span class="upi-mark">G Pay</span> Pay with Google Pay</a>
      <a class="btn btn-outline btn-block upi-alt" href="${esc(upi.link)}">PhonePe, Paytm or other UPI app</a>` : ''}
    <div class="upi-qr ${isMobile ? 'small' : ''}">
      <img src="/api/orders/${encodeURIComponent(token)}/upi-qr.svg" alt="UPI QR code for ${money(o.total)}" width="220" height="220">
      <div><b>${isMobile ? 'Or scan from another phone' : 'Scan with GPay or any UPI app'}</b>
        <p class="muted">Amount <b>${money(o.total)}</b></p>
        <button class="upi-id" id="copyUpi" title="Copy UPI ID">${esc(upi.id)} <span>Copy</span></button></div>
    </div>

    <div class="pay-step"><span class="n">2</span><div><b>Enter the transaction ID</b><small>Required to confirm your order</small></div></div>
    <label class="field utr"><input id="upiRef" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="12-digit UPI transaction ID"></label>
    <p class="utr-help">In GPay: open the payment → copy the <b>UPI transaction ID</b>. In PhonePe it's called <b>UTR</b>.</p>
    <button class="btn btn-dark btn-block" id="upiDone" disabled>Confirm my order</button>
    ${cashOk ? `<button class="btn btn-ghost btn-block" id="cashBtn">${o.type === 'delivery' ? 'Pay cash on delivery instead' : 'Pay at the counter instead'}</button>` : ''}
  </div>`;
}

// ---- order updates on the customer's phone ----
let pushState = pushSupported() ? (Notification.permission === 'granted' ? 'renew' : Notification.permission) : 'unsupported';
function notifyPanel() {
  if (pushState === 'on') return `<div class="panel notify on">🔔 <span>We'll send a notification when your order is accepted and when it's ready.</span></div>`;
  if (pushState === 'unsupported' || pushState === 'denied' || pushState === 'renew') return '';
  return `<div class="panel notify"><span class="bell">🔔</span><span class="txt"><b>Get notified when your food is ready</b><small>Even if you close this page.</small></span>
    <button class="btn btn-primary" id="notifyBtn">Notify me</button></div>`;
}

// ---- digital bill ----
function showBill(o, store) {
  const html = billHTML(o, store);
  let d = $('#billDlg');
  if (!d) { d = document.createElement('dialog'); d.id = 'billDlg'; d.className = 'sheet bill-dlg'; document.body.append(d); }
  d.innerHTML = `<div class="bill-head"><b>Bill #${esc(o.code)}</b><button class="icon-btn" data-x aria-label="Close">✕</button></div>
    <iframe title="Bill" class="bill-frame"></iframe>
    <div class="bill-actions"><button class="btn btn-primary btn-block" data-print>🖨️ Print or save as PDF</button></div>`;
  d.querySelector('iframe').srcdoc = html;
  d.onclick = (e) => {
    if (e.target === d || e.target.closest('[data-x]')) d.close();
    if (e.target.closest('[data-print]')) printReceipt(html);
  };
  d.showModal();
}

function renderRecent() {
  const list = recentOrders();
  $('#root').innerHTML = `<section class="track-hero"><h1>Your orders</h1><p>Orders placed from this device.</p></section>
    <div class="panel recent">${list.length ? list.map((o) => `<a href="/track?o=${esc(o.token)}"><span>${esc(o.code)}</span>
      <span class="muted">${new Date(o.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} →</span></a>`).join('')
      : '<p class="muted">No orders yet.</p>'}</div>`;
}

async function refresh() {
  try {
    const { order, store, upi, cash } = await api(`/api/orders/${encodeURIComponent(token)}`);
    cashOk = !!cash;
    const sig = JSON.stringify(order);
    if (lastStatus && order.status !== lastStatus && order.status !== 'new') {
      chime(); // ring while the page is open
      toast(headline(order)[0]);
    }
    lastStatus = order.status;
    if (pushState === 'renew' && !['completed', 'cancelled'].includes(order.status)) {
      pushState = 'on'; // permission was given before: register this order too
      enablePush(`/api/orders/${encodeURIComponent(token)}/push`, false).then((s) => { pushState = s; }).catch(() => { pushState = 'default'; });
    }
    if (sig !== last) { last = sig; render(order, store, upi); }
    clearTimeout(timer);
    if (!['completed', 'cancelled'].includes(order.status)) timer = setTimeout(refresh, 5000);
  } catch (e) {
    $('#root').innerHTML = `<div class="empty-state"><div>🤔</div>${esc(e.message)}</div>`;
  }
}

if (token) refresh(); else renderRecent();
document.addEventListener('visibilitychange', () => { if (!document.hidden && token) refresh(); });
