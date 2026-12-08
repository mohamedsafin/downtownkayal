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
