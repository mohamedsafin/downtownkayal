import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import compression from 'compression';
import { db, usingPostgres, getSettings, setSettings, getMenu, getItem, rowToOrder } from './db.js';
import { vapidPublicKey, saveSubscription, orderChanged, orderEdited, sendTest } from './push.js';
import { shopStatus, validTime } from './hours.js';
import { saveShot, latestShot, shotCount, getShot, staleShots } from './payshot.js';

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'downtown123';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const RZP_KEY = process.env.RAZORPAY_KEY_ID || '';
const RZP_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const RAZORPAY = Boolean(RZP_KEY && RZP_SECRET);
const STORE = {
  name: 'Down Town',
  city: 'Kayalpattinam',
  phone: process.env.STORE_PHONE || '+919381818171',
  address: 'Souk, Customs Rd, Odakkarai, Kayalpattinam, Tamil Nadu 628204',
  // as printed on the shop's bills
  gstin: process.env.STORE_GSTIN || '33ABSFM5090R1ZC',
  billAddress: process.env.STORE_BILL_ADDRESS || 'F1, Souk Complex, Diamond Beach, Kayalpatnam, Tamil Nadu 628204',
};

if (!process.env.ADMIN_PASSWORD) console.warn('⚠  ADMIN_PASSWORD not set — using default "downtown123". Set it in .env before going live.');
if (!RAZORPAY) console.warn('⚠  Razorpay keys not set — online payment runs in DEMO mode.');

const ACTIVE = ['new', 'preparing', 'ready', 'out_for_delivery'];
const FLOW = {
  new: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['out_for_delivery', 'completed', 'cancelled'],
  out_for_delivery: ['completed', 'cancelled'],
};

const app = express();
app.disable('x-powered-by');
// Route handlers are async (database calls); pass their errors to the error handler instead of crashing
for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
  const orig = app[m].bind(app);
  app[m] = (route, ...fns) => (fns.length ? orig(route, ...fns.map((fn) => (fn.length < 4
    ? (req, res, next) => { try { Promise.resolve(fn(req, res, next)).catch(next); } catch (e) { next(e); } }
    : fn))) : orig(route));
}
// Behind a hosting proxy (Render etc.) read the real visitor IP, so rate limits apply per customer
if (process.env.RENDER || process.env.TRUST_PROXY) app.set('trust proxy', 1);
// gzip pages, scripts and JSON; never the live order stream (it must flush instantly)
app.use(compression({ filter: (req, res) => !req.path.endsWith('/stream') && compression.filter(req, res) }));
app.use(express.json({ limit: '50kb' }));
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
app.use(express.static(pub, { extensions: ['html'] }));

const fail = (res, code, msg) => res.status(code).json({ error: msg });

// ---------- realtime (Server-Sent Events) for the admin panel ----------
const streams = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of streams) res.write(msg);
  if (event === 'order') orderChanged(data).catch((e) => console.warn('push:', e.message)); // phone notifications
}
const getOrderById = async (id) => (Number.isInteger(Number(id)) ? rowToOrder(await db.get('SELECT * FROM orders WHERE id = ?', Number(id))) : null);
const getOrderByToken = async (t) => rowToOrder(await db.get('SELECT * FROM orders WHERE token = ?', String(t)));

// Uploaded menu photos
app.get('/img/u/:id', async (req, res) => {
  const id = Number(req.params.id);
  const p = Number.isInteger(id) ? await db.get('SELECT mime, data FROM photos WHERE id = ?', id) : null;
  if (!p) return res.status(404).end();
  res.type(p.mime).set('Cache-Control', 'public, max-age=31536000, immutable').send(Buffer.from(p.data));
});

// ---------- public API ----------
// what customers may see of the settings (printer details stay private)
const publicSettings = (s) => {
  const { printer_ip, printer_port, printer_width, printer_auto, ...rest } = s;
  return { ...rest, status: shopStatus(s) };
};
app.get('/api/menu', async (_req, res) => {
  const s = await getSettings();
  res.json({ store: STORE, settings: publicSettings(s), payments: { byType: Object.fromEntries(['delivery', 'takeaway', 'dinein'].map((t) => [t, payMethods(s, t)])), demo: !RAZORPAY }, menu: await getMenu() });
});

const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now(), key = req.ip;
  const list = (hits.get(key) || []).filter((t) => now - t < 10 * 60_000);
  if (list.length >= 15) return fail(res, 429, 'Too many orders from this device. Please call us.');
  list.push(now); hits.set(key, list); next();
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

// Checks a cart + customer details sent by the browser and prices it from the menu.
// Returns { error } or the order fields. `keep` holds the current order when the customer edits it.
async function buildOrder(b, s, keep = null) {
  const type = b.type;
  if (!['delivery', 'takeaway', 'dinein'].includes(type)) return { error: 'Choose delivery, takeaway or dine-in.' };
  if (type === 'delivery' && !s.delivery_enabled && keep?.type !== 'delivery') return { error: 'Delivery is paused right now. Try takeaway.' };

  const name = clean(b.name, 60);
  let phone = String(b.phone ?? '').replace(/\D/g, '').replace(/^(91)(?=\d{10}$)/, '');
  if (!phone && keep) phone = keep.phone; // the order page never shows the full number, so an edit may leave it out
  const address = clean(b.address, 300);
  const table = clean(b.table, 10);
  const notes = clean(b.notes, 300);
  if (!name) return { error: 'Please enter your name.' };
  if (!/^[6-9]\d{9}$/.test(phone)) return { error: 'Please enter a valid 10-digit mobile number.' };
  if (type === 'delivery' && address.length < 10) return { error: 'Please enter your full delivery address.' };

  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 60) return { error: 'Your cart is empty.' };
  const lines = [];
  let feeFree = true;
  for (const it of b.items) {
    const item = await getItem(Number(it.id));
    const v = item?.variants[Number(it.v) || 0];
    const qty = Math.floor(Number(it.qty));
    if (!item || !v) return { error: 'Some items in your cart are no longer on the menu. Please refresh.' };
    // an item already in the order may stay even if it just sold out
    const had = keep?.items.some((l) => l.id === item.id && (l.variant || '') === (v.label || ''));
    if (!item.available && !had) return { error: `${item.name} is sold out right now.` };
    if (!(qty >= 1 && qty <= 30)) return { error: 'Invalid quantity.' };
    lines.push({ id: item.id, name: item.name, variant: v.label, veg: item.veg, price: v.price * 100, qty });
    if (!item.no_delivery_fee) feeFree = false;
  }
  const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
  // a cart made only of "no delivery fee" items skips the delivery charge and the minimum order
  if (type === 'delivery' && !feeFree && subtotal < s.min_delivery_order * 100)
    return { error: `Minimum order for delivery is ₹${s.min_delivery_order}.` };
  const delivery_fee = type === 'delivery' && !feeFree && subtotal < s.free_delivery_above * 100 ? s.delivery_fee * 100 : 0;
  const gst = Math.round((subtotal * s.gst_percent) / 100);
  const total = subtotal + gst + delivery_fee;

  const payment_method = ['online', 'upi', 'cash'].includes(b.payment) ? b.payment : '';
  if (!payMethods(s, type).includes(payment_method)) return { error: 'Please choose an available payment option.' };
  return {
    type, table_no: type === 'dinein' && table ? table : null, name, phone, address: type === 'delivery' ? address : null, notes: notes || null,
    items: JSON.stringify(lines), subtotal, gst, delivery_fee, total, payment_method,
    status: payment_method === 'cash' ? 'new' : 'pending_payment',
  };
}

app.post('/api/orders', rateLimit, async (req, res) => {
  const s = await getSettings();
  const st = shopStatus(s);
  if (!st.open) return fail(res, 400, `Sorry, we are not taking orders right now (${st.text}).`);
  const f = await buildOrder(req.body || {}, s);
  if (f.error) return fail(res, 400, f.error);
  const now = Date.now();
  const token = crypto.randomBytes(12).toString('base64url');
  const id = await db.insert(`INSERT INTO orders (token, type, table_no, name, phone, address, notes, items, subtotal, gst, delivery_fee, total,
      payment_method, payment_status, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    token, f.type, f.table_no, f.name, f.phone, f.address, f.notes, f.items, f.subtotal, f.gst, f.delivery_fee, f.total,
    f.payment_method, 'unpaid', f.status, now, now);
  const order = await getOrderById(id);
  if (order.status === 'new') broadcast('order', order);
  res.json({ token, code: order.code, status: order.status });
});

// The customer can change their order until the kitchen has it: a UPI order before it is confirmed,
// a cash order before the shop accepts it.
const canEdit = (o) => (o.status === 'pending_payment' && o.payment_status !== 'paid')
  || (o.status === 'new' && o.payment_method === 'cash');
const MAX_EDITS = 5;

app.put('/api/orders/:token', rateLimit, async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o) return fail(res, 404, 'Order not found');
  if (!canEdit(o)) return fail(res, 400, 'The kitchen already has this order, so it cannot be changed here. Please call us to change it.');
  if ((o.edits || 0) >= MAX_EDITS) return fail(res, 400, 'This order has been changed too many times. Please call us to change it.');
  const s = await getSettings();
  const f = await buildOrder(req.body || {}, s, o);
  if (f.error) return fail(res, 400, f.error);
  const now = Date.now();
  // only if nobody moved the order on in the meantime (e.g. the shop accepted it a second ago)
  const r = await db.run(`UPDATE orders SET type = ?, table_no = ?, name = ?, phone = ?, address = ?, notes = ?, items = ?, subtotal = ?, gst = ?,
      delivery_fee = ?, total = ?, payment_method = ?, status = ?, edits = ?, updated_at = ? WHERE id = ? AND status = ?`,
    f.type, f.table_no, f.name, f.phone, f.address, f.notes, f.items, f.subtotal, f.gst, f.delivery_fee, f.total,
    f.payment_method, f.status, (o.edits || 0) + 1, now, o.id, o.status);
  if (!r.changes) return fail(res, 409, 'The kitchen just took this order, so it cannot be changed now. Please call us.');
  await staleShots(o.id); // an earlier payment screenshot no longer matches the new order
  const order = await getOrderById(o.id);
  // the shop sees cash orders straight away: show them the change (or take the card away if it now waits for UPI)
  if (o.status === 'new' || order.status === 'new') { broadcast('order', order); if (order.status === 'new') orderEdited(order).catch(() => {}); }
  res.json({ token: order.token, code: order.code, status: order.status });
});

// iPhone only allows notifications from a site added to the Home Screen, and the Home Screen app does not
// share Safari's saved data. This manifest makes that app open straight on the customer's order.
app.get('/order.webmanifest', (req, res) => {
  const t = String(req.query.o || '');
  const start = /^[\w-]{8,40}$/.test(t) ? `/track?o=${t}` : '/';
  res.type('application/manifest+json').set('Cache-Control', 'no-store').send(JSON.stringify({
    name: 'Down Town order', short_name: 'Down Town', id: start, start_url: start, scope: '/', display: 'standalone',
    background_color: '#fbf6f2', theme_color: '#e4252b',
    icons: [{ src: '/img/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' }],
  }));
});

// Payment options for an order type. With a UPI ID set: UPI for everyone (+ Razorpay only if real keys exist);
// cash for each order type only while the shop allows it (cash on delivery / pay at counter).
function payMethods(s, type) {
  const m = [];
  if (s.upi_id) m.push('upi');
  if (RAZORPAY || !s.upi_id) m.push('online');
  const cash = { delivery: s.cod_enabled, takeaway: s.cod_takeaway, dinein: s.cod_dinein }[type];
  if (!s.upi_id || cash) m.push('cash');
  return m;
}

// Customer-facing view of an order (no internal ids)
function publicOrder(o) {
  const { id, rzp_order_id, rzp_payment_id, phone, pay_check, pay_shot_id, ...rest } = o;
  return { ...rest, phone: phone ? `••••••${phone.slice(-4)}` : null };
}

app.get('/api/orders/:token', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o) return fail(res, 404, 'Order not found');
  const s = await getSettings();
  const upi = o.payment_method === 'upi' && o.status === 'pending_payment' && s.upi_id
    ? { id: s.upi_id, name: s.upi_name, merchant: s.upi_merchant_name, note: upiNote(o), link: upiLink(o, s) } : null;
  const shot = upi ? publicShot(await latestShot(o.id)) : null;
  res.json({ order: publicOrder(o), store: STORE, upi, shot, cash: payMethods(s, o.type).includes('cash'), editable: canEdit(o) && (o.edits || 0) < MAX_EDITS });
});

// ---- Direct UPI (GPay / PhonePe / Paytm to the shop's own UPI ID) ----
// The amount is pre-filled, but UPI gives no confirmation back to us, so staff verify it in their UPI app.
const upiNote = (o) => `Down Town order ${o.code}`;
function upiLink(o, s) {
  const q = new URLSearchParams({ pa: s.upi_id, pn: s.upi_name, am: (o.total / 100).toFixed(2), cu: 'INR', tn: upiNote(o) });
  return `upi://pay?${q.toString().replace(/\+/g, '%20').replace(/%40/g, '@')}`;
}

// ---- push notifications ----
app.get('/api/push/key', (_req, res) => res.json({ key: vapidPublicKey }));
app.post('/api/orders/:token/push', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o) return fail(res, 404, 'Order not found');
  const err = await saveSubscription(req.body?.subscription, 'order', o.token);
  err ? fail(res, 400, err) : res.json({ ok: true });
});

app.get('/api/orders/:token/upi-qr.svg', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  const s = await getSettings();
  if (!o || o.payment_method !== 'upi' || !s.upi_id) return res.status(404).end();
  const svg = await QRCode.toString(upiLink(o, s), { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#17110f', light: '#ffffff' } });
  res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
});
// PNG copy to save to the phone's gallery and scan from inside the UPI app (works where app links are refused)
app.get('/api/orders/:token/upi-qr.png', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  const s = await getSettings();
  if (!o || o.payment_method !== 'upi' || !s.upi_id) return res.status(404).end();
  const png = await QRCode.toBuffer(upiLink(o, s), { type: 'png', width: 640, margin: 4, errorCorrectionLevel: 'M' });
  res.type('image/png').set('Cache-Control', 'no-store').attachment(`down-town-${o.code}.png`).send(png);
});

// ---- UPI payment screenshot ----
// What the customer sees about their latest screenshot (no OCR text, no staff-only warnings)
const publicShot = (sh) => sh && {
  id: sh.id, state: sh.state,
  pass: !!sh.result?.pass, message: sh.result?.message || null,
  checks: (sh.result?.checks || []).map(({ key, label, ok, detail }) => ({ key, label, ok, detail })),
};
const SHOT_TYPES = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46] };

app.post('/api/orders/:token/screenshot', express.raw({ type: 'image/*', limit: '8mb' }), async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o || o.payment_method !== 'upi' || o.status !== 'pending_payment') return fail(res, 400, 'This order is not waiting for a UPI payment.');
  const mime = String(req.headers['content-type'] || '').split(';')[0];
  const buf = req.body, sig = SHOT_TYPES[mime];
  if (!sig || !Buffer.isBuffer(buf) || buf.length < 1000 || !sig.every((b, i) => buf[i] === b))
    return fail(res, 400, 'Please upload the screenshot as a JPG, PNG or WebP image.');
  if (await shotCount(o.id) >= 10) return fail(res, 429, 'Too many uploads for this order. Please call us and we will help.');
  try {
    const id = await saveShot(o, buf, mime);
    res.json({ shot: { id, state: 'checking', pass: false, checks: [] } });
  } catch (e) {
    if (e.status) return fail(res, e.status, e.message);
    fail(res, 400, 'We could not open this image. Please upload the screenshot again.');
  }
});

app.get('/api/orders/:token/screenshot', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o) return fail(res, 404, 'Order not found');
  res.set('Cache-Control', 'no-store').json({ shot: publicShot(await latestShot(o.id)) });
});

// "Confirm my order": allowed only when the server's own check of the latest screenshot passed.
// The order then reaches the kitchen marked UNPAID until staff see the money in their UPI app.
app.post('/api/orders/:token/upi-done', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o || o.payment_method !== 'upi' || o.status !== 'pending_payment') return fail(res, 400, 'Not possible for this order');
  const sh = await latestShot(o.id);
  if (!sh) return fail(res, 400, 'Please upload your payment screenshot first.');
  if (sh.state === 'checking') return fail(res, 400, 'Your screenshot is still being checked. Please wait a moment.');
  if (!sh.result?.pass) return fail(res, 400, sh.result?.message || 'Your screenshot did not pass the checks.');
  // the check must have been made against this order as it is now
  if (sh.result.expected?.orderId !== o.code || Math.abs(sh.result.expected.amount - o.total / 100) > 0.001)
    return fail(res, 400, 'Your order changed after the screenshot was checked. Please upload the screenshot again.');
  // check again for reuse at the moment of confirming (two orders could have been checked at the same time)
  const full = await getShot(sh.id);
  const raw = await db.get('SELECT sha256 FROM pay_shots WHERE id = ?', sh.id);
  const reused = await db.get(`SELECT o.id FROM orders o JOIN pay_shots p ON p.id = o.pay_shot_id
    WHERE p.sha256 = ? AND o.id != ? LIMIT 1`, raw.sha256, o.id);
  const utr = full.result.extracted?.utr || null;
  const utrUsed = utr ? await db.get('SELECT 1 AS x FROM orders WHERE upi_ref = ? AND id != ?', utr, o.id) : null;
  if (reused || utrUsed) return fail(res, 400, 'This payment screenshot was already used for another order.');
  const check = { pass: true, review: !!full.result.review, warnings: full.result.warnings || [], utr, shot: sh.id };
  const now = Date.now();
  await db.run(`UPDATE orders SET status = 'new', upi_ref = ?, pay_shot_id = ?, pay_check = ?, created_at = ?, updated_at = ? WHERE id = ?`,
    utr, sh.id, JSON.stringify(check), now, now, o.id);
  broadcast('order', await getOrderById(o.id));
  res.json({ ok: true });
});

// Start (or resume) online payment for a pending order
app.post('/api/orders/:token/pay', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o) return fail(res, 404, 'Order not found');
  if (o.status !== 'pending_payment') return fail(res, 400, 'This order does not need payment.');
  if (!RAZORPAY) return res.json({ mode: 'demo', amount: o.total, code: o.code });
  try {
    let rzpId = o.rzp_order_id;
    if (!rzpId) {
      const r = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${RZP_KEY}:${RZP_SECRET}`).toString('base64') },
        body: JSON.stringify({ amount: o.total, currency: 'INR', receipt: o.code, notes: { order: o.code } }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.error?.description || 'Razorpay error');
      rzpId = data.id;
      await db.run('UPDATE orders SET rzp_order_id = ? WHERE id = ?', rzpId, o.id);
    }
    res.json({ mode: 'razorpay', key: RZP_KEY, order_id: rzpId, amount: o.total, code: o.code, name: o.name, phone: o.phone });
  } catch (e) {
    console.error('Razorpay order create failed:', e.message);
    fail(res, 502, 'Could not start online payment. Please try again or pay at the counter.');
  }
});

async function markPaid(o, paymentId) {
  const now = Date.now();
  await db.run(`UPDATE orders SET payment_status = 'paid', status = 'new', rzp_payment_id = ?, created_at = ?, updated_at = ? WHERE id = ?`,
    paymentId, now, now, o.id);
  const updated = await getOrderById(o.id);
  broadcast('order', updated);
  return updated;
}

app.post('/api/orders/:token/verify', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o) return fail(res, 404, 'Order not found');
  if (o.payment_status === 'paid') return res.json({ ok: true });
  if (!RAZORPAY) return fail(res, 400, 'Online payments not configured.');
  const { razorpay_payment_id: pid, razorpay_order_id: oid, razorpay_signature: sig } = req.body || {};
  if (!pid || !sig || oid !== o.rzp_order_id) return fail(res, 400, 'Payment details missing.');
  const expected = crypto.createHmac('sha256', RZP_SECRET).update(`${oid}|${pid}`).digest('hex');
  if (expected.length !== String(sig).length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(sig))))
    return fail(res, 400, 'Payment verification failed.');
  await markPaid(o, pid);
  res.json({ ok: true });
});

// Demo payment (only when Razorpay keys are not configured)
app.post('/api/orders/:token/demo-pay', async (req, res) => {
  if (RAZORPAY) return fail(res, 404, 'Not available');
  const o = await getOrderByToken(req.params.token);
  if (!o || o.status !== 'pending_payment') return fail(res, 400, 'Nothing to pay');
  await markPaid(o, 'demo_' + crypto.randomBytes(6).toString('hex'));
  res.json({ ok: true });
});

// Customer gave up on online payment → switch to cash / pay at counter
app.post('/api/orders/:token/pay-cash', async (req, res) => {
  const o = await getOrderByToken(req.params.token);
  if (!o || o.status !== 'pending_payment') return fail(res, 400, 'Not possible for this order');
  if (!payMethods(await getSettings(), o.type).includes('cash')) return fail(res, 400, 'Cash is not accepted for this order. Please pay by UPI.');
  const now = Date.now();
  await db.run(`UPDATE orders SET payment_method = 'cash', status = 'new', created_at = ?, updated_at = ? WHERE id = ?`, now, now, o.id);
  broadcast('order', await getOrderById(o.id));
  res.json({ ok: true });
});

// ---------- admin auth ----------
const sign = (v) => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('base64url');
function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function isAdmin(req) {
  const t = readCookie(req, 'dt_admin');
  if (!t) return false;
  const [exp, sig] = t.split('.');
  return sig && sig === sign(exp) && Number(exp) > Date.now();
}
function requireAdmin(req, res, next) {
  isAdmin(req) ? next() : fail(res, 401, 'Please log in');
}

const loginFails = new Map();
app.post('/api/admin/login', (req, res) => {
  const f = loginFails.get(req.ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return fail(res, 429, 'Too many attempts. Wait a minute.');
  const pw = String(req.body?.password ?? '');
  const ok = pw.length === ADMIN_PASSWORD.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(ADMIN_PASSWORD));
  if (!ok) {
    f.n += 1; if (f.n >= 5) { f.until = Date.now() + 60_000; f.n = 0; }
    loginFails.set(req.ip, f);
    return fail(res, 401, 'Wrong password');
  }
  loginFails.delete(req.ip);
  const exp = String(Date.now() + 14 * 24 * 3600_000);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `dt_admin=${exp}.${sign(exp)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${14 * 24 * 3600}${secure}`);
  res.json({ ok: true });
});
app.post('/api/admin/logout', (_req, res) => {
  res.setHeader('Set-Cookie', 'dt_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/admin/me', (req, res) => res.json({ admin: isAdmin(req) }));

// ---------- admin API ----------
// The shop computer's print helper signs in with a printer key (built into its setup file) instead of the
// admin password. The key opens only what the helper needs.
let printerKey = null;
async function getPrinterKey(renew = false) {
  if (!renew && printerKey) return printerKey;
  const row = renew ? null : await db.get("SELECT value FROM settings WHERE key = 'printer_key'");
  printerKey = row?.value || crypto.randomBytes(24).toString('base64url');
  if (!row) await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', 'printer_key', printerKey);
  return printerKey;
}
const PRINTER_ROUTES = new Set(['GET /settings', 'GET /stream', 'GET /orders', 'POST /printer/hello', 'GET /print-agent.js']);
app.use('/api/admin', async (req, res, next) => {
  if (isAdmin(req)) return next();
  const k = String(req.headers['x-printer-key'] || '');
  if (k && PRINTER_ROUTES.has(`${req.method} ${req.path}`)) {
    const key = await getPrinterKey();
    if (k.length === key.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(key))) return next();
  }
  fail(res, 401, 'Please log in');
});

app.post('/api/admin/push/test', async (_req, res) => {
  const n = await sendTest();
  n ? res.json({ ok: true }) : fail(res, 400, 'No device has alerts turned on yet.');
});
app.post('/api/admin/push', async (req, res) => {
  const err = await saveSubscription(req.body?.subscription, 'admin');
  err ? fail(res, 400, err) : res.json({ ok: true });
});

app.get('/api/admin/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  streams.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(ping); streams.delete(res); });
});

// Start of "today" in India time (UTC+5:30)
function istDayStart(offsetDays = 0) {
  const IST = 5.5 * 3600_000;
  const d = new Date(Date.now() + IST);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - IST - offsetDays * 24 * 3600_000;
}

app.get('/api/admin/orders', async (req, res) => {
  const scope = req.query.scope;
  let rows;
  if (scope === 'active') {
    rows = await db.all(`SELECT * FROM orders WHERE status IN (${ACTIVE.map(() => '?').join(',')}) ORDER BY created_at`, ...ACTIVE);
  } else {
    const days = Math.min(Math.max(Number(req.query.days) || 0, 0), 90);
    rows = await db.all(`SELECT * FROM orders WHERE created_at >= ? AND status != 'pending_payment' ORDER BY created_at DESC LIMIT 500`,
      istDayStart(days));
  }
  res.json({ orders: rows.map(rowToOrder) });
});

app.get('/api/admin/stats', async (_req, res) => {
  // Sales of the last 7 days (India time), worked out here so it runs the same on SQLite and Postgres
  const days = [6, 5, 4, 3, 2, 1, 0].map((d) => ({ start: istDayStart(d), end: istDayStart(d - 1), orders: 0, revenue: 0 }));
  const rows = await db.all(`SELECT type, total, payment_method, payment_status, items, created_at FROM orders
    WHERE created_at >= ? AND status NOT IN ('pending_payment','cancelled')`, days[0].start);
  const today = days[6];
  const q = { orders: 0, revenue: 0, online: 0, cash: 0, delivery: 0, takeaway: 0, dinein: 0 };
  const qty = new Map();
  for (const o of rows) {
    const t = Number(o.created_at);
    const day = days.find((d) => t >= d.start && t < d.end);
    if (day) { day.orders += 1; day.revenue += o.total; }
    if (day !== today) continue;
    q.orders += 1; q.revenue += o.total;
    if (['online', 'upi'].includes(o.payment_method) && o.payment_status === 'paid') q.online += o.total;
    if (o.payment_method === 'cash') q.cash += o.total;
    if (o.type in q) q[o.type] += 1;
    for (const l of JSON.parse(o.items)) qty.set(l.name, (qty.get(l.name) || 0) + l.qty);
  }
  const top = [...qty].map(([item, n]) => ({ item, qty: n })).sort((a, b) => b.qty - a.qty).slice(0, 5);
  res.json({ ...q, top, week: days.map(({ start, orders, revenue }) => ({ start, orders, revenue })) });
});

app.patch('/api/admin/orders/:id', async (req, res) => {
  const o = await getOrderById(req.params.id);
  if (!o) return fail(res, 404, 'Order not found');
  const { status, paid, payReject } = req.body || {};
  const now = Date.now();
  if (payReject === true) {
    // staff checked their UPI app and the money is not there: cancel the order and tell the customer why
    if (o.payment_method !== 'upi' || o.payment_status === 'paid') return fail(res, 400, 'Only an unpaid UPI order can have its payment rejected');
    if (!(FLOW[o.status] || []).includes('cancelled')) return fail(res, 400, `Cannot cancel an order that is ${o.status}`);
    const check = { ...(o.pay_check || {}), rejected: true, rejected_at: now };
    await db.run(`UPDATE orders SET status = 'cancelled', payment_status = 'rejected', pay_check = ?, updated_at = ? WHERE id = ?`,
      JSON.stringify(check), now, o.id);
  } else if (status) {
    if (!(FLOW[o.status] || []).includes(status)) return fail(res, 400, `Cannot move order from ${o.status} to ${status}`);
    if (status === 'out_for_delivery' && o.type !== 'delivery') return fail(res, 400, 'Not a delivery order');
    await db.run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', status, now, o.id);
    if (status === 'completed' && o.payment_method === 'cash')
      await db.run(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, o.id);
  }
  if (paid === true) await db.run(`UPDATE orders SET payment_status = 'paid', updated_at = ? WHERE id = ?`, now, o.id);
  const updated = await getOrderById(o.id);
  broadcast('order', updated);
  res.json({ order: updated });
});

app.get('/api/admin/menu', async (_req, res) => res.json({ menu: await getMenu() }));

function parseVariants(v) {
  if (!Array.isArray(v) || v.length < 1 || v.length > 6) return null;
  const out = v.map((x) => ({ label: clean(x.label, 20), price: Math.round(Number(x.price)) }));
  return out.every((x) => x.price > 0 && x.price < 100000) ? out : null;
}

app.patch('/api/admin/items/:id', async (req, res) => {
  const item = await getItem(Number(req.params.id));
  if (!item) return fail(res, 404, 'Item not found');
  const b = req.body || {};
  const name = b.name !== undefined ? clean(b.name, 60) : item.name;
  const variants = b.variants !== undefined ? parseVariants(b.variants) : item.variants;
  if (!name || !variants) return fail(res, 400, 'Invalid name or prices');
  const available = b.available !== undefined ? !!b.available : item.available;
  const veg = b.veg !== undefined ? !!b.veg : item.veg;
  const image = b.image !== undefined ? (clean(b.image, 500) || null) : item.image;
  const tag = b.tag !== undefined ? (clean(b.tag, 20) || null) : item.tag;
  const description = b.description !== undefined ? (clean(b.description, 240) || null) : item.description;
  const noFee = b.no_delivery_fee !== undefined ? !!b.no_delivery_fee : item.no_delivery_fee;
  const cat = b.category_id !== undefined ? (await db.get('SELECT id FROM categories WHERE id = ?', String(b.category_id)))?.id : item.category_id;
  if (!cat) return fail(res, 400, 'Unknown category');
  await db.run('UPDATE items SET name=?, variants=?, available=?, veg=?, image=?, tag=?, description=?, category_id=?, no_delivery_fee=? WHERE id=?',
    name, JSON.stringify(variants), available ? 1 : 0, veg ? 1 : 0, image, tag, description, cat, noFee ? 1 : 0, item.id);
  if (image !== item.image) await prunePhotos();
  broadcast('menu', {});
  res.json({ item: await getItem(item.id) });
});

// New display order after drag and drop: ids in the order they should appear
app.put('/api/admin/items/order', async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every(Number.isInteger)) return fail(res, 400, 'Invalid order');
  if (!ids.length) return res.json({ ok: true });
  const base = (await db.get('SELECT COALESCE(MIN(sort),0) AS m FROM items WHERE id IN (' + ids.map(() => '?').join(',') + ')', ...ids)).m;
  for (const [i, id] of ids.entries()) await db.run('UPDATE items SET sort = ? WHERE id = ?', base + i, id);
  broadcast('menu', {});
  res.json({ ok: true });
});

app.post('/api/admin/items', async (req, res) => {
  const b = req.body || {};
  const name = clean(b.name, 60);
  const variants = parseVariants(b.variants);
  const cat = await db.get('SELECT id FROM categories WHERE id = ?', String(b.category_id));
  if (!name || !variants || !cat) return fail(res, 400, 'Name, category and price are required');
  const id = await db.insert('INSERT INTO items (category_id, name, veg, variants, tag, description, image, no_delivery_fee, sort) VALUES (?,?,?,?,?,?,?,?, (SELECT COALESCE(MAX(sort),0)+1 FROM items))',
    cat.id, name, b.veg ? 1 : 0, JSON.stringify(variants), clean(b.tag, 20) || null, clean(b.description, 240) || null, clean(b.image, 500) || null, b.no_delivery_fee ? 1 : 0);
  broadcast('menu', {});
  res.json({ item: await getItem(id) });
});

app.delete('/api/admin/items/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (Number.isInteger(id)) await db.run('DELETE FROM items WHERE id = ?', id);
  await prunePhotos();
  broadcast('menu', {});
  res.json({ ok: true });
});

// ---- Menu photos uploaded from the admin page (stored in the database, already resized by the browser) ----
const PHOTO_TYPES = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46] };
app.post('/api/admin/photos', express.raw({ type: 'image/*', limit: '3mb' }), async (req, res) => {
  const mime = String(req.headers['content-type'] || '').split(';')[0];
  const sig = PHOTO_TYPES[mime];
  const buf = req.body;
  if (!sig || !Buffer.isBuffer(buf) || buf.length < 100 || !sig.every((b, i) => buf[i] === b))
    return fail(res, 400, 'Please choose a JPG, PNG or WebP photo.');
  const id = await db.insert('INSERT INTO photos (mime, data, created_at) VALUES (?,?,?)', mime, buf, Date.now());
  res.json({ url: `/img/u/${id}` });
});

// Remove uploaded photos no menu item uses any more (keeps the newest few in case an upload is about to be saved)
async function prunePhotos() {
  const used = new Set((await db.all("SELECT image FROM items WHERE image LIKE '/img/u/%'")).map((r) => Number(r.image.split('/').pop())));
  const recent = Date.now() - 60 * 60 * 1000;
  for (const { id } of await db.all('SELECT id FROM photos WHERE created_at < ?', recent))
    if (!used.has(Number(id))) await db.run('DELETE FROM photos WHERE id = ?', id);
}

// Payment screenshots for staff: the image and everything that was read from it
app.get('/api/admin/shots/:id', async (req, res) => {
  const sh = Number.isInteger(Number(req.params.id)) ? await getShot(Number(req.params.id)) : null;
  if (!sh) return fail(res, 404, 'Screenshot not found');
  const { data, mime, ...info } = sh;
  res.json({ shot: { ...info, image: `/api/admin/shots/${sh.id}/image` } });
});
app.get('/api/admin/shots/:id/image', async (req, res) => {
  const sh = Number.isInteger(Number(req.params.id)) ? await getShot(Number(req.params.id)) : null;
  if (!sh) return res.status(404).end();
  res.type(sh.mime).set('Cache-Control', 'private, max-age=3600').set('X-Content-Type-Options', 'nosniff').send(Buffer.from(sh.data));
});

// QR code that opens this website (or a table's ordering link). Uses the address the admin is browsing on,
// so it is always right for wherever the site is hosted.
app.get('/api/admin/qr', async (req, res) => {
  const p = String(req.query.path || '/');
  if (!/^\/(\?table=\d{1,3})?$/.test(p)) return fail(res, 400, 'Bad path');
  const url = `${req.protocol}://${req.get('host')}${p}`;
  const opts = { margin: 2, errorCorrectionLevel: 'H', color: { dark: '#17110f', light: '#ffffff' } };
  const name = p === '/' ? 'downtown-website-qr' : `downtown-table-${p.split('=')[1]}-qr`;
  if (req.query.download) res.set('Content-Disposition', `attachment; filename="${name}.${req.query.format === 'png' ? 'png' : 'svg'}"`);
  res.set('Cache-Control', 'no-store');
  if (req.query.format === 'png') return res.type('png').send(await QRCode.toBuffer(url, { ...opts, width: 1200 }));
  res.type('image/svg+xml').send(await QRCode.toString(url, { ...opts, type: 'svg' }));
});

app.get('/api/admin/settings', async (_req, res) => {
  const s = await getSettings();
  res.json({ settings: s, status: shopStatus(s), printer: printerState(), razorpay: RAZORPAY });
});

// ---------- network printer ----------
// The website runs in the cloud and cannot reach a printer on the shop's Wi-Fi. A small helper
// (print-agent.js) runs on a computer in the shop: it listens to this admin stream and prints.
const printer = { seen: 0, ok: false, error: '', name: '' };
const printerState = () => ({ online: Date.now() - printer.seen < 75_000, ok: printer.ok, error: printer.error, name: printer.name, seen: printer.seen || null });
app.post('/api/admin/printer/hello', (req, res) => {
  const was = printerState();
  printer.seen = Date.now();
  printer.ok = !!req.body?.ok;
  printer.error = String(req.body?.error || '').slice(0, 200);
  printer.name = String(req.body?.name || '').slice(0, 60);
  const now = printerState();
  if (was.online !== now.online || was.ok !== now.ok || was.error !== now.error) broadcast('printer', now);
  res.json({ ok: true });
});
setInterval(() => { if (printer.seen && !printerState().online && printer.ok !== null) { printer.ok = null; broadcast('printer', printerState()); } }, 30_000);
// the print helper, downloadable from the admin panel
// the print helper as one file: the shared ticket code (public/escpos.js) goes in place of its import
app.get('/api/admin/print-agent.js', async (_req, res) => {
  const read = (f) => fs.promises.readFile(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
  const [agent, tickets] = await Promise.all([read('./print-agent.js'), read('./public/escpos.js')]);
  const one = agent.replace(/^import \{[^}]*\} from '\.\/public\/escpos\.js';$/m, () => tickets.replace(/^export /gm, ''));
  res.set('Cache-Control', 'no-store').attachment('print-agent.mjs').type('text/javascript').send(one);
});
// One-click setup for a Windows computer: installs Node.js if needed, fetches the helper, starts it with Windows
// and runs it. The file carries the printer key, so nobody types a password.
app.get('/api/admin/printer-setup.bat', async (req, res) => {
  if (!isAdmin(req)) return fail(res, 401, 'Please log in');
  const site = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
  const bat = printerBat(site, await getPrinterKey());
  res.set('Cache-Control', 'no-store').attachment('Down Town printer.bat').type('application/octet-stream').send(bat.replace(/\r?\n/g, '\r\n'));
});
// Make a new key: setup files downloaded before stop working (use if one was shared by mistake)
app.post('/api/admin/printer/new-key', async (req, res) => {
  if (!isAdmin(req)) return fail(res, 401, 'Please log in');
  await getPrinterKey(true);
  res.json({ ok: true });
});
function printerBat(site, key) {
  return `@echo off
title Down Town printer - keep this window open
setlocal
set "SITE=${site}"
set "PRINTER_KEY=${key}"
set "APPDIR=%LOCALAPPDATA%\\DownTownPrinter"
if not exist "%APPDIR%" mkdir "%APPDIR%"
echo.
echo  Down Town printer
echo  -----------------
echo.

rem --- 1. Node.js (installed once) ---
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE=%ProgramFiles%\\nodejs\\node.exe"
if defined NODE goto havenode
echo  Installing Node.js - one time only. Please wait and click Yes if Windows asks.
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE=%ProgramFiles%\\nodejs\\node.exe"
if defined NODE goto havenode
echo.
echo  Could not install Node.js by itself. The download page will open now:
echo  install the LTS version, then double-click this file again.
start "" https://nodejs.org/en/download
pause
exit /b 1
:havenode

rem --- 2. Start with Windows (a copy of this file in the Startup folder) ---
set "STARTUP=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Down Town printer.bat"
if /i not "%~f0"=="%STARTUP%" copy /y "%~f0" "%STARTUP%" >nul && echo  Will start by itself when this computer turns on.

rem --- 3. Get the latest print helper and run it (restarts by itself if it stops) ---
:run
echo  Connecting to %SITE% ...
curl -fsSL --retry 3 --retry-delay 5 -H "x-printer-key: %PRINTER_KEY%" -o "%APPDIR%\\print-agent.new" "%SITE%/api/admin/print-agent.js"
set "CURLERR=%errorlevel%"
if "%CURLERR%"=="0" move /y "%APPDIR%\\print-agent.new" "%APPDIR%\\print-agent.mjs" >nul
if "%CURLERR%"=="22" (
  echo.
  echo  This setup file is no longer valid. Download a new one from Admin - Settings - Receipt printer.
  pause
  exit /b 1
)
if not exist "%APPDIR%\\print-agent.mjs" (
  echo  Could not reach the website. Check the internet. Trying again in 30 seconds...
  timeout /t 30 >nul
  goto run
)
"%NODE%" "%APPDIR%\\print-agent.mjs"
if "%errorlevel%"=="3" (
  echo.
  echo  This setup file is no longer valid. Download a new one from Admin - Settings - Receipt printer.
  pause
  exit /b 1
)
echo  The printer helper stopped. Starting again in 10 seconds - close this window to stop it.
timeout /t 10 >nul
goto run
`;
}
app.post('/api/admin/print', async (req, res) => {
  if (!printerState().online) return fail(res, 409, 'The print helper is not running on the shop computer.');
  const kind = ['kot', 'bill', 'test'].includes(req.body?.kind) ? req.body.kind : null;
  if (!kind) return fail(res, 400, 'Bad print type');
  const order = kind === 'test' ? null : await getOrderById(req.body?.orderId);
  if (kind !== 'test' && !order) return fail(res, 404, 'Order not found');
  broadcast('print', { kind, order, store: STORE });
  res.json({ ok: true });
});
app.put('/api/admin/settings', async (req, res) => {
  const b = { ...(req.body || {}) };
  if ('upi_id' in b) {
    b.upi_id = String(b.upi_id || '').trim().toLowerCase();
    if (b.upi_id && !/^[a-z0-9._-]{2,256}@[a-z]{2,64}$/.test(b.upi_id)) return fail(res, 400, 'That does not look like a UPI ID (example: downtown@okaxis).');
  }
  if ('upi_name' in b) b.upi_name = String(b.upi_name || '').trim().slice(0, 50);
  if ('upi_merchant_name' in b) b.upi_merchant_name = String(b.upi_merchant_name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  for (const k of ['open_time', 'close_time'])
    if (k in b && !validTime(b[k])) return fail(res, 400, 'Enter the time like 17:30.');
  if ('closed_days' in b) {
    if (!Array.isArray(b.closed_days) || !b.closed_days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return fail(res, 400, 'Bad closed days');
    b.closed_days = [...new Set(b.closed_days)].sort().join(',');
  }
  if ('printer_ip' in b) {
    b.printer_ip = String(b.printer_ip || '').trim();
    if (b.printer_ip && !/^(\d{1,3}\.){3}\d{1,3}$|^[a-z0-9.-]{1,100}$/i.test(b.printer_ip)) return fail(res, 400, 'Enter the printer IP address like 192.168.1.50.');
  }
  if ('printer_port' in b && !(Number.isInteger(+b.printer_port) && +b.printer_port > 0 && +b.printer_port < 65536)) return fail(res, 400, 'Printer port must be a number like 9100.');
  if ('printer_width' in b && ![58, 80].includes(+b.printer_width)) return fail(res, 400, 'Paper width is 58 or 80 mm.');
  if ('printer_auto' in b && !['off', 'new', 'accept'].includes(b.printer_auto)) return fail(res, 400, 'Bad auto print choice');
  await setSettings(b);
  const s = await getSettings();
  broadcast('settings', s);
  res.json({ settings: s, status: shopStatus(s) });
});

// Anything that went wrong inside a route (for example the database being briefly unreachable)
app.use((err, req, res, _next) => {
  if (err.type === 'entity.too.large') return fail(res, 413, 'That file is too big.');
  if (err.type === 'entity.parse.failed') return fail(res, 400, 'Invalid request');
  console.error(req.method, req.path, err);
  if (!res.headersSent) fail(res, 500, 'Something went wrong. Please try again.');
});

app.listen(PORT, () => {
  console.log(`\n  Down Town ordering  →  http://localhost:${PORT}   (data: ${usingPostgres ? 'Postgres' : 'local file'})`);
  console.log(`  Admin panel         →  http://localhost:${PORT}/admin\n`);
});
