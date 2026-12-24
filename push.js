// Web Push notifications: new orders to the shop's phones, status updates to the customer.
// They arrive even when the site is closed or the phone is locked (Android; iPhone once the site is on the home screen).
import webpush from 'web-push';
import { db, usingPostgres, getSetting, putSettingRaw } from './db.js';

// One row per device AND purpose: the same phone can get shop alerts (role 'admin', token '') and updates
// for each of its own orders (role 'order', token = order token) without one replacing the other.
await db.exec(`CREATE TABLE IF NOT EXISTS push_targets (
  endpoint TEXT NOT NULL, role TEXT NOT NULL, token TEXT NOT NULL DEFAULT '', sub TEXT NOT NULL,
  created_at ${usingPostgres ? 'BIGINT' : 'INTEGER'} NOT NULL, PRIMARY KEY (endpoint, role, token)
)`);
// carry over devices saved by the older one-row-per-device table
await db.exec(`CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY, sub TEXT NOT NULL, role TEXT NOT NULL, token TEXT, created_at ${usingPostgres ? 'BIGINT' : 'INTEGER'} NOT NULL
)`);
await db.run(`INSERT INTO push_targets (endpoint, role, token, sub, created_at)
  SELECT endpoint, role, COALESCE(token, ''), sub, created_at FROM push_subs WHERE true ON CONFLICT DO NOTHING`);
await db.run('DELETE FROM push_subs');

// VAPID keys identify this server to the browsers' push services. Set them in the environment to keep
// subscriptions working across restarts; otherwise a pair is generated once and kept in the database.
async function vapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY)
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  let publicKey = await getSetting('vapid_public'), privateKey = await getSetting('vapid_private');
  if (!publicKey || !privateKey) {
    ({ publicKey, privateKey } = webpush.generateVAPIDKeys());
    await putSettingRaw('vapid_public', publicKey); await putSettingRaw('vapid_private', privateKey);
  }
  return { publicKey, privateKey };
}
const keys = await vapidKeys();
webpush.setVapidDetails(process.env.PUBLIC_URL || 'https://downtownkayal.onrender.com', keys.publicKey, keys.privateKey);
export const vapidPublicKey = keys.publicKey;

// Returns an error message, or null when saved.
export async function saveSubscription(sub, role, token = null) {
  const ok = sub && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) && sub.endpoint.length < 1000
    && typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string';
  if (!ok) return 'Invalid subscription';
  token = token || '';
  if (role === 'order' && Number((await db.get(`SELECT COUNT(*) AS n FROM push_targets WHERE role = 'order' AND token = ?`, token)).n) >= 5) return null;
  const json = JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
  await db.run(`INSERT INTO push_targets (endpoint, role, token, sub, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (endpoint, role, token) DO UPDATE SET sub = excluded.sub`, sub.endpoint, role, token, json, Date.now());
  // the browser's keys may have changed: keep its other rows working too
  await db.run('UPDATE push_targets SET sub = ? WHERE endpoint = ?', json, sub.endpoint);
  return null;
}

async function send(rows, payload) {
  const body = JSON.stringify(payload);
  await Promise.all(rows.map(async (r) => {
    try {
      await webpush.sendNotification(JSON.parse(r.sub), body, { TTL: 1800, urgency: 'high' });
    } catch (e) {
      // 404/410: the phone unsubscribed or the browser data was cleared
      if (e.statusCode === 404 || e.statusCode === 410) await db.run('DELETE FROM push_targets WHERE endpoint = ?', r.endpoint);
      else console.warn('push failed:', e.statusCode || e.message);
    }
  }));
}

const money = (p) => '₹' + (p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const typeName = { delivery: '🛵 Delivery', takeaway: '🛍️ Takeaway', dinein: '🍽️ Dine-in' };

function customerMessage(o, prev) {
  const ready = { delivery: 'Packed and waiting for the rider.', takeaway: 'Ready for pickup! Show this order number at the counter.', dinein: 'Your food is ready and on its way to your table.' };
  switch (o.status) {
    case 'new': return prev === 'pending_payment' ? ['Order received ✓', 'The kitchen will confirm it in a moment.'] : null;
    case 'preparing': return ['Cooking now 🔥', 'Your order has been accepted and is being freshly prepared.'];
    case 'ready': return ['Your order is ready', ready[o.type]];
    case 'out_for_delivery': return ['On the way 🛵', 'Your order is out for delivery.'];
    case 'completed': return ['Enjoy your meal!', 'Thanks for ordering from Down Town.'];
    case 'cancelled': return o.payment_status === 'rejected'
      ? ['Payment not received', 'We could not find your UPI payment, so this order was cancelled. Please call us if money left your account.']
      : ['Order cancelled', 'Sorry, we could not take this order. Please call us if you have questions.'];
  }
  return null;
}

// Last status/payment seen for each order, so only real changes notify.
const seen = new Map();
for (const r of await db.all(`SELECT id, status, payment_status FROM orders WHERE status NOT IN ('completed', 'cancelled')`))
  seen.set(r.id, { status: r.status, paid: r.payment_status === 'paid' });

export async function orderChanged(o) {
  const before = seen.get(o.id);
  const paid = o.payment_status === 'paid';
  if (['completed', 'cancelled'].includes(o.status)) seen.delete(o.id); else seen.set(o.id, { status: o.status, paid });
  if (before && before.status === o.status && before.paid === paid) return;

  if (o.status === 'new' && before?.status !== 'new') {
    const items = o.items.map((l) => `${l.qty}× ${l.name}`).join(', ');
    send(await db.all(`SELECT * FROM push_targets WHERE role = 'admin'`), {
      title: `New order #${o.code} · ${money(o.total)}`,
      body: `${typeName[o.type]}${o.table_no ? ` · Table ${o.table_no}` : ''} · ${o.name}\n${items}`,
      tag: `order-${o.code}`, url: '/admin/', sticky: true,
    });
  }

  const subs = await db.all(`SELECT * FROM push_targets WHERE role = 'order' AND token = ?`, o.token);
  if (!subs.length) return;
  let msg = before?.status !== o.status ? customerMessage(o, before?.status) : null;
  if (!msg && paid && before && !before.paid && o.payment_method !== 'cash') msg = ['Payment received ✓', `We've received your ${money(o.total)} payment.`];
  if (msg) send(subs, { title: `${msg[0]} · #${o.code}`, body: msg[1], tag: `order-${o.code}`, url: `/track?o=${o.token}`, sticky: ['ready', 'out_for_delivery'].includes(o.status) });
}

// The customer changed an order the shop can already see
export async function orderEdited(o) {
  const items = o.items.map((l) => `${l.qty}× ${l.name}`).join(', ');
  await send(await db.all(`SELECT * FROM push_targets WHERE role = 'admin'`), {
    title: `Order #${o.code} changed · ${money(o.total)}`,
    body: `${o.name} changed their order. Now: ${items}`,
    tag: `order-${o.code}`, url: '/admin/', sticky: true,
  });
}

export async function sendTest() {
  const rows = await db.all(`SELECT * FROM push_targets WHERE role = 'admin'`);
  await send(rows, { title: 'Down Town alerts are working ✓', body: 'New orders will show up here like this.', tag: 'test', url: '/admin/' });
  return rows.length;
}
