// Receipt printer tickets (ESC/POS bytes): kitchen ticket (KOT), bill and test page.
// Shared by the admin page (Android POS printing through the RawBT app) and the print helper
// (network printers), so both print exactly the same tickets. Works in browsers and in Node.

const ESC = 0x1b, GS = 0x1d;
// receipt printers know plain ASCII; swap the few characters we use
const ascii = (s) => String(s ?? '').replace(/₹/g, 'Rs.').replace(/[×✕]/g, 'x').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .normalize('NFKD').replace(/[^\x20-\x7e\n]/g, '');

export class Ticket {
  constructor(width) { this.cols = Number(width) === 58 ? 32 : 48; this.parts = [ESC, 0x40]; }
  raw(...b) { this.parts.push(...b); return this; }
  align(a) { return this.raw(ESC, 0x61, { left: 0, center: 1, right: 2 }[a]); }
  bold(on) { return this.raw(ESC, 0x45, on ? 1 : 0); }
  size(n) { return this.raw(GS, 0x21, n === 2 ? 0x11 : n === 3 ? 0x01 : 0); } // 2 = double, 3 = tall
  text(s = '') { for (const ch of ascii(s) + '\n') this.parts.push(ch.charCodeAt(0)); return this; }
  line(ch = '-') { return this.text(ch.repeat(this.cols)); }
  lr(l, r, cols = this.cols) {
    l = ascii(l); r = ascii(r);
    const sp = Math.max(1, cols - l.length - r.length);
    return this.text(l.length + r.length >= cols ? l + '\n' + ' '.repeat(Math.max(0, cols - r.length)) + r : l + ' '.repeat(sp) + r);
  }
  wrap(s, indent = '') { // word-wrap long lines
    const words = ascii(s).split(' '); let cur = '';
    for (const w of words) { if ((cur + ' ' + w).trim().length > this.cols - indent.length && cur) { this.text(indent + cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
    if (cur) this.text(indent + cur);
    return this;
  }
  cut() { return this.text('\n\n\n').raw(GS, 0x56, 0x42, 0x00); }
  bytes() { return Uint8Array.from(this.parts); }
}

const IST = 5.5 * 3600_000, pad = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ist = (t) => new Date(Number(t) + IST);
const day = (t) => { const d = ist(t); return `${pad(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`; };
const time = (t) => { const d = ist(t); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const amt = (p) => (p / 100).toFixed(2);
const orderType = (o) => ({ takeaway: 'PARCEL', delivery: 'DELIVERY', dinein: `DINE-IN${o.table_no ? ' - TABLE ' + o.table_no : ''}` })[o.type] || o.type;
const qty = (o) => o.items.reduce((a, l) => a + l.qty, 0);
const payLabel = (o) => o.payment_method === 'cash' ? (o.type === 'delivery' ? 'Cash on delivery' : 'Cash') : o.payment_method === 'upi' ? 'UPI' : 'Online';

export function kot(o, changed, width) {
  const t = new Ticket(width);
  t.align('center').size(2).bold(true).text(`KOT ${o.code}`).size(0);
  if (changed) t.text('** CHANGED BY CUSTOMER **');
  t.bold(false).text(`${day(o.created_at)}  ${time(o.created_at)}`).line()
    .size(2).bold(true).text(orderType(o)).size(0).bold(false).line().align('left');
  for (const l of o.items) {
    t.size(3).bold(true).wrap(`${l.qty} x ${l.name}`).size(0).bold(false);
    if (l.variant) t.text(`    (${l.variant})`);
  }
  if (o.notes) t.line().bold(true).wrap('NOTE: ' + o.notes).bold(false);
  t.line().lr(o.name || '', `Qty ${qty(o)}`);
  return t.cut().bytes();
}

export function bill(o, store, width) {
  const t = new Ticket(width), c = t.cols;
  t.align('center').size(2).bold(true).text('DOWN TOWN').size(0).bold(false)
    .text(`GSTIN-${store.gstin}`).wrap(store.billAddress).text(`TEL: ${String(store.phone).replace(/^\+91/, '')}`)
    .bold(true).text('TAX INVOICE').bold(false).line().align('left')
    .lr(`${day(o.created_at)} ${time(o.created_at)}`, `Inv# ${o.code}`)
    .text(`Customer: ${o.name || 'Walk-in'}${/^\d{10}$/.test(o.phone || '') ? ' ' + o.phone : ''}`)
    .bold(true).text(`Order type: ${orderType(o)}`).bold(false);
  if (o.address) t.wrap('Address: ' + o.address);
  t.line();
  const right = (q, rate, total) => `${String(q).padStart(3)} ${rate.padStart(8)} ${total.padStart(9)}`;
  t.lr('ITEM', right('QTY', 'RATE', 'AMOUNT'));
  o.items.forEach((l, i) => {
    t.wrap(`${i + 1}. ${l.name}${l.variant ? ` (${l.variant})` : ''}`);
    t.text(' '.repeat(Math.max(0, c - 22)) + right(l.qty, amt(l.price), amt(l.price * l.qty)));
  });
  t.line().lr('Subtotal', amt(o.subtotal));
  if (o.delivery_fee) t.lr('Delivery charge', amt(o.delivery_fee));
  if (o.gst) t.lr('GST', amt(o.gst));
  t.line('=').size(3).bold(true).lr('TOTAL TO PAY', 'Rs.' + amt(o.total)).size(0).bold(false).line('=')
    .lr(payLabel(o) + (o.payment_status === 'paid' ? ' (paid)' : ' (due)'), amt(o.total));
  if (o.upi_ref) t.text('UPI Txn ID: ' + o.upi_ref);
  if (o.notes) t.wrap('Note: ' + o.notes);
  t.line().align('center').text(`Printed ${day(Date.now())} ${time(Date.now())}`).text('Thank you, visit again!');
  return t.cut().bytes();
}

// lines: extra details to show (e.g. which computer / printer)
export function testPage(width, lines = []) {
  const t = new Ticket(width);
  t.align('center').size(2).bold(true).text('DOWN TOWN').size(0).bold(false).text('Printer test').line().align('left');
  lines.forEach((l) => t.text(l));
  t.text(`Paper: ${t.cols === 32 ? 58 : 80} mm (${t.cols} characters)`).text('1234567890'.repeat(5).slice(0, t.cols))
    .line().align('center').text('If you can read this, printing works.');
  return t.cut().bytes();
}
