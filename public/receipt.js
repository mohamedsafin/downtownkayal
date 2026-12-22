// Kitchen ticket (KOT) and customer bill, laid out like the shop's 80 mm thermal receipts.
// Used by the admin panel (print) and the customer's order page (digital bill).
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const amt = (p) => (p / 100).toFixed(2);
const pad = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (t) => { const d = new Date(t); return `${pad(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()}`; };
const time = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const orderType = (o) => ({ takeaway: 'PARCEL', delivery: 'DELIVERY', dinein: `DINE-IN${o.table_no ? ` · TABLE ${o.table_no}` : ''}` })[o.type] || o.type;
const qtyTotal = (o) => o.items.reduce((a, l) => a + l.qty, 0).toFixed(2);
const payLabel = (o) => o.payment_method === 'cash' ? (o.type === 'delivery' ? 'Cash on delivery' : 'Cash') : o.payment_method === 'upi' ? 'UPI' : 'Online';
const phoneOk = (p) => p && /^\d{10}$/.test(p);

const CSS = `
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #fff; color: #000; }
  body { font: 12px/1.35 'Courier New', ui-monospace, monospace; width: 72mm; margin: 0 auto; padding: 4mm 1mm 8mm; }
  .c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; }
  .logo { display: block; width: 34mm; margin: 0 auto 2mm; filter: grayscale(1) contrast(4) brightness(.6); }
  .big { font-size: 15px; font-weight: 700; letter-spacing: 1px; }
  .huge { font-size: 18px; font-weight: 700; letter-spacing: 2px; }
  hr { border: 0; border-top: 1px dashed #000; margin: 2mm 0; }
  hr.stars { border-top: 2px dotted #000; }
  table { width: 100%; border-collapse: collapse; }
  td, th { padding: .5mm 0; vertical-align: top; font-weight: 400; text-align: left; }
  th { font-weight: 700; }
  .grid3 td:nth-child(2) { text-align: center; } .grid3 td:nth-child(3) { text-align: right; }
  .items td.n { white-space: nowrap; }
  .kot-items td { font-size: 15px; font-weight: 700; padding: 1mm 0; }
  .kot-items small { display: block; font-size: 12px; font-weight: 400; }
  .total td { font-size: 16px; font-weight: 700; }
  .muted { font-size: 11px; }
`;

const wrap = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style></head><body>${body}</body></html>`;

// Kitchen order ticket
export function kotHTML(o, store) {
  return wrap(`KOT ${o.code}`, `
    <div class="c muted">GSTIN-${esc(store.gstin)}</div>
    <div class="c big">KOT# ${esc(o.code)}</div>
    <hr>
    <table class="grid3"><tr><td>Date</td><td>Time</td><td>Terminal</td></tr>
      <tr><td>${day(o.created_at)}</td><td>${time(o.created_at)}</td><td>Online</td></tr></table>
    <hr>
    <div class="c huge">${esc(orderType(o))}</div>
    <hr>
    <table class="kot-items"><tr><th style="width:12mm">QTY</th><th>ITEM</th></tr>
      ${o.items.map((l) => `<tr><td>${l.qty}</td><td>X ${esc(l.name)}${l.variant ? `<small>(${esc(l.variant)})</small>` : ''}</td></tr>`).join('')}
    </table>
    ${o.notes ? `<hr><div class="b">Note: ${esc(o.notes)}</div>` : ''}
    <hr>
    <table><tr><td>Customer</td><td class="r">TotalQty</td></tr>
      <tr><td>${esc(o.name || '')}</td><td class="r b">${qtyTotal(o)}</td></tr></table>
    <hr>`);
}

// Customer bill (tax invoice)
export function billHTML(o, store, { logo = '/img/logo.png' } = {}) {
  const gstPct = o.subtotal ? ((o.gst / o.subtotal) * 100).toFixed(1) : '0.0';
  return wrap(`Bill ${o.code}`, `
    <img class="logo" src="${esc(logo)}" alt="Down Town">
    <div class="c">GSTIN-${esc(store.gstin)}</div>
    <div class="c">${esc(store.billAddress)}</div>
    <div class="c">TEL : ${esc(String(store.phone).replace(/^\+91/, ''))}</div>
    <div class="c big" style="margin-top:1mm">TAX INVOICE</div>
    <hr>
    <table><tr><td>Date</td><td>Time</td><td>Terminal</td><td class="r">Inv#</td></tr>
      <tr><td>${day(o.created_at)}</td><td>${time(o.created_at)}</td><td>Online</td><td class="r">${esc(o.code)}</td></tr></table>
    <div class="b">Order#: ${esc(o.code)}</div>
    <div>Customer : ${esc(o.name || 'Walk-in Customer')}${phoneOk(o.phone) ? ` ${esc(o.phone)}` : ''}</div>
    <div class="b">Order Type : ${esc(orderType(o))}</div>
    ${o.address ? `<div>Address : ${esc(o.address)}</div>` : ''}
    <hr>
    <table class="items">
      <tr><th>SL</th><th>ITEM</th><th class="r">QTY</th><th class="r">RATE</th><th class="r">GST%</th><th class="r">AMOUNT</th></tr>
      ${o.items.map((l, i) => `
        <tr><td>${i + 1}</td><td colspan="5">${esc(l.name)}${l.variant ? ` (${esc(l.variant)})` : ''}</td></tr>
        <tr><td></td><td></td><td class="r n">${l.qty}</td><td class="r n">${amt(l.price)}</td><td class="r n">${gstPct}%</td><td class="r n">${amt(l.price * l.qty)}</td></tr>`).join('')}
    </table>
    <hr>
    <table>
      <tr><td>Subtotal</td><td class="r">${amt(o.subtotal)}</td></tr>
      ${o.delivery_fee ? `<tr><td>Delivery charge</td><td class="r">${amt(o.delivery_fee)}</td></tr>` : ''}
      ${o.gst ? `<tr><td>GST</td><td class="r">${amt(o.gst)}</td></tr>` : ''}
    </table>
    <hr>
    <table><tr><td>Taxable Amount</td><td class="r">${amt(o.total - o.gst)}</td></tr></table>
    <hr class="stars">
    <table class="total"><tr><td>Total To Pay</td><td class="r">${amt(o.total)}</td></tr></table>
    <hr class="stars">
    <table><tr><td>${payLabel(o)}${o.payment_status === 'paid' ? '' : ' (due)'}</td><td class="r">${amt(o.total)}</td></tr>
      ${o.upi_ref ? `<tr><td colspan="2" class="muted">UPI Txn ID: ${esc(o.upi_ref)}</td></tr>` : ''}</table>
    ${o.notes ? `<hr><div>Note : ${esc(o.notes)}</div>` : ''}
    <hr>
    <table><tr><td>User</td><td class="c">TotalQty</td><td class="r">Printed At</td></tr>
      <tr><td>Online</td><td class="c">${qtyTotal(o)}</td><td class="r">${day(Date.now())} ${time(Date.now())}</td></tr></table>
    <hr>
    <div class="c" style="margin-top:3mm">Thank you visit again</div>`);
}

// Print a receipt document. Phones get a new tab (their browsers print the whole page, not a frame).
export function printReceipt(html) {
  const auto = html.replace('</body>', `<script>addEventListener('load',()=>setTimeout(()=>print(),250))<\/script></body>`);
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    const w = window.open('', '_blank');
    if (w) { w.document.open(); w.document.write(auto); w.document.close(); return; }
  }
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.append(f);
  f.contentWindow.document.open(); f.contentWindow.document.write(html); f.contentWindow.document.close();
  const go = () => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 60_000); };
  const img = f.contentWindow.document.querySelector('img');
  if (img && !img.complete) { img.onload = img.onerror = go; } else setTimeout(go, 150);
}
