// Shared helpers for customer pages
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// amounts are in paise
export const money = (p) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

export function toast(msg, kind = '') {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.className = 'toast show ' + kind;
  t.textContent = msg;
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = 'toast'), 3200);
}

// ---- recent orders (kept on this device) ----
export function rememberOrder(token, code) {
  const list = recentOrders().filter((o) => o.token !== token);
  list.unshift({ token, code, at: Date.now() });
  localStorage.setItem('dt_orders', JSON.stringify(list.slice(0, 10)));
}
export function recentOrders() {
  try { return JSON.parse(localStorage.getItem('dt_orders')) || []; } catch { return []; }
}

// ---- online payment ----
function loadScript(src) {
  return new Promise((ok, bad) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Could not load payment window. Check your internet.'));
    document.head.append(s);
  });
}

function demoPayDialog(amount, code) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'sheet demo-pay';
    d.innerHTML = `
      <div class="sheet-body center">
        <div class="demo-badge">DEMO MODE</div>
        <h3>Pay ${money(amount)}</h3>
        <p class="muted">Order ${esc(code)}. Razorpay keys are not configured yet, so this simulates a successful UPI / card payment.</p>
        <button class="btn btn-primary btn-block" data-a="pay">Simulate successful payment</button>
        <button class="btn btn-ghost btn-block" data-a="cancel">Cancel</button>
      </div>`;
    document.body.append(d);
    d.showModal();
    d.addEventListener('click', (e) => {
      const a = e.target.dataset.a;
      if (a) { d.close(); d.remove(); resolve(a === 'pay'); }
    });
    d.addEventListener('cancel', () => { d.remove(); resolve(false); });
  });
}

/** Opens payment for an order. Resolves true when paid, false when the customer closes the window. */
export async function payOnline(token) {
  const p = await api(`/api/orders/${token}/pay`, { body: {} });
  if (p.mode === 'demo') {
    const ok = await demoPayDialog(p.amount, p.code);
    if (ok) await api(`/api/orders/${token}/demo-pay`, { body: {} });
    return ok;
  }
  await loadScript('https://checkout.razorpay.com/v1/checkout.js');
  return new Promise((resolve, reject) => {
    const rzp = new window.Razorpay({
      key: p.key,
      order_id: p.order_id,
      amount: p.amount,
      currency: 'INR',
      name: 'Down Town',
      description: `Order ${p.code}`,
      prefill: { name: p.name, contact: p.phone },
      theme: { color: '#D7262E' },
      handler: async (r) => {
        try { await api(`/api/orders/${token}/verify`, { body: r }); resolve(true); } catch (e) { reject(e); }
      },
      modal: { ondismiss: () => resolve(false) },
    });
    rzp.on('payment.failed', () => toast('Payment failed. You can retry or pay at the counter.', 'error'));
    rzp.open();
  });
}

// ---- phone notifications (Web Push) ----
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// iPhone / iPad (iPadOS reports itself as a Mac with a touch screen)
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isInstalled = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
// On iPhone, notifications work only from the Home Screen app (iOS 16.4 or newer)
export const iosNeedsInstall = () => isIOS() && !isInstalled();
export const iosHelpHTML = (what) => `<ol class="ios-steps">
  <li>Tap the <b>Share</b> button <span class="ios-share" aria-hidden="true"></span> at the bottom of Safari (it may be under <b>⋯</b>)</li>
  <li>Choose <b>Add to Home Screen</b>, then <b>Add</b></li>
  <li>Open <b>Down Town</b> from your Home Screen and tap <b>${what}</b></li>
</ol><p class="ios-note">Needs iOS 16.4 or newer. Use Safari to add it.</p>`;
const b64ToBytes = (s) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const bytesToB64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Subscribes this phone and registers it at `savePath`. With ask=false it only renews an existing permission.
// Returns 'on', 'default' (not asked yet), 'denied' or 'unsupported'. Throws an Error with a plain reason if a step fails.
export async function enablePush(savePath, ask = true) {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission !== 'granted') {
    if (!ask) return 'default';
    const p = await Notification.requestPermission();
    if (p !== 'granted') return p === 'denied' ? 'denied' : 'default';
  }
  const step = async (why, fn) => { try { return await fn(); } catch (e) { throw new Error(`${why} (${e.message || e})`); } };
  const reg = await step('Could not start the alert service', async () => {
    await navigator.serviceWorker.register('/sw.js');
    return navigator.serviceWorker.ready;
  });
  const { key } = await step('Could not reach the shop server. Check your internet', async () => {
    const r = await fetch('/api/push/key'); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
  });
  const sub = await step('This browser refused to register for alerts. Try Chrome, or check that Google services are allowed', async () => {
    let s = await reg.pushManager.getSubscription();
    // the server's key changes if its database was reset: subscribe again with the new one
    if (s && s.options?.applicationServerKey && bytesToB64(s.options.applicationServerKey) !== key) { await s.unsubscribe(); s = null; }
    return s ?? reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  });
  await step('Could not save this device on the server', async () => {
    const r = await fetch(savePath, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
  });
  return 'on';
}

// Shows a popup notification from this page (used when the tab is in the background).
// Phones only allow notifications from the service worker, so prefer that. Same `tag` = replaces, never stacks.
export async function localNotify(title, { body = '', tag, url = location.pathname + location.search, sticky = false } = {}) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  const opts = { body, tag, renotify: !!tag, icon: '/img/icon-192.png', requireInteraction: sticky,
    vibrate: sticky ? [300, 120, 300, 120, 600] : [200, 100, 200], data: { url } };
  try {
    const reg = 'serviceWorker' in navigator && (await navigator.serviceWorker.getRegistration('/'));
    if (reg) { await reg.showNotification(title, opts); return true; }
    const n = new Notification(title, opts);
    n.onclick = () => { window.focus(); n.close(); };
    return true;
  } catch { return false; }
}

// While the tab is hidden, blink its title so the waiting order is easy to spot among other tabs.
let blinkTimer, baseTitle;
export function blinkTitle(msg) {
  if (!document.hidden) return;
  baseTitle ??= document.title;
  clearInterval(blinkTimer);
  let on = false;
  blinkTimer = setInterval(() => { on = !on; document.title = on ? msg : baseTitle; }, 1000);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && blinkTimer) { clearInterval(blinkTimer); blinkTimer = null; document.title = baseTitle; }
});

// Short three-note chime (needs one tap on the page first, as browsers block sound until then)
let ctx;
export function chime(loud = false) {
  try {
    ctx ??= new AudioContext();
    if (ctx.state !== 'running') ctx.resume();
    const t = ctx.currentTime;
    [[880, 0], [1175, .16], [1568, .32]].forEach(([f, d]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(loud ? 0.5 : 0.3, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.5);
      o.connect(g).connect(ctx.destination); o.start(t + d); o.stop(t + d + 0.55);
    });
  } catch {}
  navigator.vibrate?.([200, 100, 200]);
}

// Browsers keep sound off until the person touches the page: switch it on at the first tap anywhere,
// so a later "order ready" can ring even if nobody touches the phone then.
function unlockAudio() {
  try { ctx ??= new AudioContext(); if (ctx.state !== 'running') ctx.resume(); } catch {}
}
['pointerdown', 'keydown', 'touchend'].forEach((ev) => document.addEventListener(ev, unlockAudio, { capture: true, passive: true }));

// Loud phone-style ring (two bursts of a bright bell), for "your order is ready"
export function ring() {
  try {
    ctx ??= new AudioContext();
    if (ctx.state !== 'running') ctx.resume();
    const out = ctx.createDynamicsCompressor(); out.threshold.value = -10; out.ratio.value = 4; out.connect(ctx.destination);
    const t0 = ctx.currentTime;
    for (let burst = 0; burst < 2; burst++) {
      for (let k = 0; k < 10; k++) { // fast trill like an old phone bell
        const t = t0 + burst * 1.2 + k * 0.08;
        [[1318, 'square', 0.35], [1760, 'triangle', 0.5]].forEach(([f, type, vol]) => {
          const o = ctx.createOscillator(), g = ctx.createGain();
          o.type = type; o.frequency.value = k % 2 ? f * 1.12 : f;
          g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
          o.connect(g).connect(out); o.start(t); o.stop(t + 0.08);
        });
      }
    }
  } catch {}
  navigator.vibrate?.([400, 150, 400, 150, 800]);
}
