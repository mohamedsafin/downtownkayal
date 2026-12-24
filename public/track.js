import { $, esc, money, api, toast, recentOrders, payOnline, enablePush, pushSupported, chime, ring, localNotify, blinkTitle, iosNeedsInstall, iosHelpHTML } from './common.js';

// "Ready" rings every 6 s (up to 10 times) until the customer touches the page
let ringTimer = null;
function startRinging() {
  stopRinging(); let n = 0; ring();
  ringTimer = setInterval(() => { if (++n >= 10) stopRinging(); else ring(); }, 6000);
}
function stopRinging() { clearInterval(ringTimer); ringTimer = null; }
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, stopRinging, { capture: true, passive: true }));
import { billHTML, printReceipt } from './receipt.js';

const token = new URLSearchParams(location.search).get('o');
let editable = false;
// "Add to Home Screen" on iPhone should open this order, not the menu
if (token) document.querySelector('link[rel=manifest]')?.setAttribute('href', `/order.webmanifest?o=${encodeURIComponent(token)}`);
let timer, last = '', lastStatus = '';
// payment screenshot state (kept outside render so a refresh doesn't lose it)
let shot = null, preview = null, uploading = false, shotTimer = null, upiNow = null, orderNow = null;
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
      ? ['Complete your payment', `Pay ${money(o.total)} by UPI, then upload the payment screenshot. Your order is confirmed only after that.`, 'pending']
      : ['Payment pending', 'Complete payment to send your order to the kitchen.', 'pending'];
    case 'new': return ['Order received!', 'The kitchen will confirm it in a moment.', ''];
    case 'preparing': return ['Cooking now 🔥', 'Your food is being freshly prepared.', ''];
    case 'ready': return o.type === 'delivery' ? ['Packed & ready', 'Waiting for the delivery rider.', '']
      : o.type === 'dinein' ? ['Coming to your table', 'Your order is ready.', ''] : ['Ready for pickup!', 'Show this order number at the counter.', ''];
    case 'out_for_delivery': return ['On the way 🛵', 'Your order is out for delivery.', ''];
    case 'completed': return [`${finalWord[o.type]} ✓`, 'Thanks for ordering from Down Town. Enjoy!', 'done'];
    case 'cancelled': return o.payment_status === 'rejected'
      ? ['Payment not received', 'We could not find your UPI payment for this order, so it was cancelled. If money left your account, please call us with the payment screenshot.', 'cancel']
      : ['Order cancelled', 'Sorry! Please call us if you have any questions.', 'cancel'];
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
      ${editable ? `<a class="edit-order" href="/?edit=${encodeURIComponent(token)}">✎ Edit order<small>${o.status === 'pending_payment' ? 'Change items before you pay' : 'Change items until we accept it'}</small></a>` : ''}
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
      <h3 class="details-head">Order details${editable ? `<a href="/?edit=${encodeURIComponent(token)}">✎ Edit</a>` : ''}</h3>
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
    catch (err) { pushState = 'error'; toast(err.message, 'error'); }
    if (pushState === 'on') toast('Done! We\'ll notify you when your order is ready.');
    if (pushState === 'denied') toast('Notifications are blocked for this site. Allow them in your browser settings.', 'error');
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
  $('#copyNote')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(upi.note); toast('Payment note copied'); } catch { toast(upi.note); }
  });
  if (upi && o.status === 'pending_payment') { upiNow = upi; orderNow = o; bindShot(); }
  $('#cashBtn')?.addEventListener('click', async () => {
    try { await api(`/api/orders/${token}/pay-cash`, { body: {} }); refresh(); } catch (err) { toast(err.message, 'error'); }
  });
}

function upiPanel(o, upi) {
  return `<div class="panel upi-pay">
    <div class="pay-step"><span class="n">1</span><div><b>Pay ${money(o.total)}</b><small>to ${esc(upi.name)}</small></div></div>
    ${isMobile ? `<div class="pay-ways">
      <div class="pay-way">
        <b>Pay to the UPI ID</b>
        <ol>
          <li>Copy the UPI ID: <button class="upi-id" id="copyUpi" title="Copy UPI ID">${esc(upi.id)} <span>Copy</span></button></li>
          <li>In GPay, PhonePe or Paytm tap <b>Pay UPI ID or number</b> (PhonePe: <b>To Mobile / UPI ID</b>) and paste it</li>
          <li>Enter <b>${money(o.total)}</b> and add the note <button class="upi-id" id="copyNote" title="Copy payment note">${esc(upi.note)} <span>Copy</span></button></li>
        </ol>
      </div>
      <div class="pay-way">
        <b>Or scan the QR from your gallery</b>
        <div class="upi-qr small">
          <img src="/api/orders/${encodeURIComponent(token)}/upi-qr.svg" alt="UPI QR code for ${money(o.total)}" width="220" height="220">
          <div><a class="btn btn-outline" href="/api/orders/${encodeURIComponent(token)}/upi-qr.png" download="down-town-${esc(o.code)}.png">⬇ Save QR</a>
            <p class="muted">In your UPI app tap <b>Scan</b> → gallery icon → pick this QR. Amount and note fill in.</p></div>
        </div>
      </div>
      <details class="quick-pay"><summary>Quick pay button</summary>
        <p class="muted">Opens your UPI app with everything filled in. Some apps refuse this with “money was not debited” — if that happens, use one of the ways above.</p>
        <a class="btn btn-outline btn-block upi-btn" href="${esc(gpayLink(upi.link))}"><span class="upi-mark">G Pay</span> Open Google Pay</a>
        <a class="btn btn-outline btn-block upi-alt" href="${esc(upi.link)}">PhonePe, Paytm or other UPI app</a>
      </details>
    </div>` : `<div class="upi-qr">
      <img src="/api/orders/${encodeURIComponent(token)}/upi-qr.svg" alt="UPI QR code for ${money(o.total)}" width="220" height="220">
      <div><b>Scan with GPay or any UPI app</b>
        <p class="muted">Amount <b>${money(o.total)}</b></p>
        <button class="upi-id" id="copyUpi" title="Copy UPI ID">${esc(upi.id)} <span>Copy</span></button></div>
    </div>

    <p class="note-help">Paying by typing the UPI ID? Add this note: <button class="upi-id" id="copyNote" title="Copy payment note">${esc(upi.note)} <span>Copy</span></button></p>`}

    <div class="pay-step"><span class="n">2</span><div><b>Upload your successful payment screenshot</b><small>Required to confirm your order</small></div></div>
    <div class="shot-howto">
      ${sampleReceipt(o, upi)}
      <div class="shot-rules">
        <p>After paying, take a screenshot of the <b>payment successful</b> screen and upload it here. It must show:</p>
        <ul>
          <li>Merchant name: <b>${esc(upi.merchant)}</b></li>
          <li>UPI ID: <b>${esc(upi.id)}</b></li>
          <li>Amount: <b>${money(o.total)}</b></li>
          <li>Payment note with your order ID: <b>${esc(o.code)}</b></li>
        </ul>
        <p class="warn-line">Screenshots with wrong or missing details are not accepted.</p>
      </div>
    </div>
    <div id="shotBox"></div>
    <button class="btn btn-primary btn-block" id="upiDone" disabled>Confirm my order</button>
    <p class="utr-help">Stuck? Call us on <a href="tel:+919381818171">093818 18171</a> and we'll help.</p>
    ${cashOk ? `<button class="btn btn-ghost btn-block" id="cashBtn">${o.type === 'delivery' ? 'Pay cash on delivery instead' : 'Pay at the counter instead'}</button>` : ''}
  </div>`;
}

// ---- payment screenshot ----
// A small example of the screen to upload, filled with this order's own details
function sampleReceipt(o, upi) {
  return `<figure class="sample-receipt" aria-label="Example of a payment screenshot">
    <figcaption>Example</figcaption>
    <div class="sr-av">${esc((upi.merchant || 'M')[0])}</div>
    <div class="sr-to"><mark>To ${esc(upi.merchant)}</mark></div>
    <div class="sr-upi"><mark>${esc(upi.id)}</mark></div>
    <div class="sr-amt"><mark>${money(o.total)}</mark></div>
    <div class="sr-ok">✓ Completed</div>
    <div class="sr-note"><mark>${esc(upi.note)}</mark></div>
  </figure>`;
}

function shotHTML() {
  if (uploading) return `<div class="shot-card"><div class="shot-prev">${preview ? `<img src="${preview}" alt="Your screenshot">` : ''}</div>
    <div class="shot-state"><span class="spin"></span> Uploading…</div></div>`;
  if (!shot) return `<label class="shot-drop">
      <input type="file" id="shotFile" accept="image/png,image/jpeg,image/webp" hidden>
      <span class="shot-ico">📷</span><b>Upload screenshot</b><small>PNG or JPG from your gallery</small>
    </label>`;
  const checking = shot.state === 'checking';
  return `<div class="shot-card ${checking ? '' : shot.pass ? 'ok' : 'bad'}">
    <div class="shot-prev">${preview ? `<img src="${preview}" alt="Your screenshot">` : '<span class="shot-ico">🖼️</span>'}</div>
    <div class="shot-body">
      ${checking ? `<div class="shot-state"><span class="spin"></span> Checking your screenshot… this can take up to a minute.</div>`
        : `<div class="shot-state ${shot.pass ? 'ok' : 'bad'}">${shot.pass ? '✓ Payment screenshot verified' : '✕ Not accepted'}</div>
           ${shot.pass ? '' : `<p class="shot-msg">${esc(shot.message || 'This screenshot does not match your order.')}</p>`}
           <ul class="checks">${(shot.checks || []).map((c) => `<li class="${c.ok ? 'ok' : 'bad'}"><span>${c.ok ? '✓' : '✕'}</span>${esc(c.label)}<small>${c.ok ? (c.key === 'duplicate' ? 'Passed' : 'Verified') : esc(c.detail)}</small></li>`).join('')}</ul>`}
      <div class="shot-actions">
        <button class="btn btn-outline" id="shotRemove" ${checking ? 'disabled' : ''}>Remove</button>
        <label class="btn btn-outline ${checking ? 'disabled' : ''}">Replace<input type="file" id="shotFile2" accept="image/png,image/jpeg,image/webp" hidden ${checking ? 'disabled' : ''}></label>
      </div>
    </div>
  </div>`;
}

function drawShot() {
  const box = $('#shotBox');
  if (!box) return;
  box.innerHTML = shotHTML();
  const done = $('#upiDone');
  // the button only follows the server's verdict; the server checks again when it is pressed
  if (done) done.disabled = !(shot && shot.state === 'done' && shot.pass);
  for (const id of ['#shotFile', '#shotFile2']) $(id)?.addEventListener('change', (e) => e.target.files[0] && uploadShot(e.target.files[0]));
  $('#shotRemove')?.addEventListener('click', () => { clearShot(); drawShot(); });
}

function clearShot() {
  if (preview) URL.revokeObjectURL(preview);
  preview = null; shot = null; clearTimeout(shotTimer);
}

async function uploadShot(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return toast('Please choose a PNG or JPG screenshot.', 'error');
  if (file.size > 8 * 1024 * 1024) return toast('That image is too large. Please upload the screenshot itself (under 8 MB).', 'error');
  clearShot();
  preview = URL.createObjectURL(file); uploading = true; drawShot();
  try {
    const r = await fetch(`/api/orders/${encodeURIComponent(token)}/screenshot`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Upload failed. Please try again.');
    shot = d.shot;
  } catch (err) { toast(err.message, 'error'); clearShot(); }
  uploading = false; drawShot(); pollShot();
}

async function pollShot() {
  clearTimeout(shotTimer);
  if (!shot || shot.state !== 'checking') return;
  shotTimer = setTimeout(async () => {
    try {
      const d = await api(`/api/orders/${encodeURIComponent(token)}/screenshot`);
      if (d.shot && d.shot.id === shot.id) shot = d.shot;
    } catch {}
    drawShot();
    if (shot?.state === 'checking') pollShot();
    else if (shot?.pass) toast('Screenshot verified. Tap "Confirm my order".');
  }, 1500);
}

function bindShot() {
  drawShot(); pollShot();
  $('#upiDone')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await api(`/api/orders/${encodeURIComponent(token)}/upi-done`, { body: {} });
      clearShot();
      toast('Order confirmed! It is with the kitchen now.'); refresh();
    } catch (err) { toast(err.message, 'error'); drawShot(); }
  });
}

// ---- order updates on the customer's phone ----
let pushState = pushSupported() ? (Notification.permission === 'granted' ? 'renew' : Notification.permission) : 'unsupported';
function notifyPanel() {
  if (pushState === 'on') return `<div class="panel notify on">🔔 <span>We'll send a notification when your order is accepted and when it's ready.</span></div>`;
  if (iosNeedsInstall()) return `<details class="panel notify ios"><summary><span class="bell">🔔</span><span class="txt"><b>Get notified when your food is ready</b><small>On iPhone: add this page to your Home Screen</small></span><span class="btn btn-outline">How</span></summary>${iosHelpHTML('Notify me')}</details>`;
  if (pushState === 'denied') return `<div class="panel notify"><span class="bell">🔕</span><span class="txt"><b>Notifications are blocked</b><small>Allow notifications for this site in your browser settings to get updates.</small></span></div>`;
  if (pushState === 'unsupported' || pushState === 'renew') return '';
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
    const { order, store, upi, cash, shot: serverShot, editable: canEdit } = await api(`/api/orders/${encodeURIComponent(token)}`);
    cashOk = !!cash;
    if (canEdit !== editable) { editable = !!canEdit; last = ''; }
    if (!shot && !uploading && serverShot) shot = serverShot; // an earlier upload (e.g. after reopening the page)
    const sig = JSON.stringify(order);
    if (lastStatus && order.status !== lastStatus && order.status !== 'new') {
      if (['ready', 'out_for_delivery'].includes(order.status)) startRinging(); else chime(true); // sound while the page is open
      const [title, body] = headline(order);
      toast(title);
      if (document.hidden) { // in another tab or app: pop up a notification (same tag as the push one, so never twice)
        localNotify(`${title} · #${order.code}`, { body, tag: `order-${order.code}` });
        blinkTitle(`🔔 ${title}`);
      }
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
