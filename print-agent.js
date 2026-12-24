// Down Town print helper: prints kitchen tickets and bills on a network receipt printer.
//
// The website runs in the cloud, so it cannot reach a printer on the shop's Wi-Fi. Run this on any
// computer in the shop that stays on and is on the same Wi-Fi as the printer:
//
//     node print-agent.mjs   (named print-agent.mjs when downloaded from the admin panel)
//
// The first time, it asks for the website address and the admin password, and saves them in
// print-agent.json next to this file. The printer's IP address, paper width and automatic printing
// are set in the admin panel (Settings → Printer), so they can be changed from a phone.
// Needs Node.js 18 or newer. Works with ESC/POS printers on port 9100 (Epson, Xprinter, TVS, etc.).

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(dir, 'print-agent.json');
const PRINTED = path.join(dir, 'print-agent-printed.json');
const log = (...a) => console.log(new Date().toLocaleTimeString('en-IN'), ...a);

// ---------- settings ----------
async function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
  c.site ||= process.env.SITE;
  c.key = process.env.PRINTER_KEY || c.key; // set by the one-click setup file: no password needed
  c.password ||= process.env.ADMIN_PASSWORD;
  if (c.site && c.key) return { ...c, site: c.site.replace(/\/+$/, '') };
  if (!c.site || !c.password) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    c.site ||= (await rl.question('Website address [https://downtownkayal.onrender.com]: ')).trim() || 'https://downtownkayal.onrender.com';
    c.password ||= (await rl.question('Admin password: ')).trim();
    rl.close();
    fs.writeFileSync(CONFIG, JSON.stringify(c, null, 2));
    log('Saved to', CONFIG);
  }
  c.site = c.site.replace(/\/+$/, '');
  return c;
}
const cfg = await loadConfig();
let settings = {}; // from the website: printer_ip, printer_port, printer_width, printer_auto
let cookie = '';
let status = { ok: false, error: 'Starting' };

// orders already printed, so a restart or reconnect never prints them twice
let printed = new Set();
try { printed = new Set(JSON.parse(fs.readFileSync(PRINTED, 'utf8'))); } catch {}
const firstRun = !fs.existsSync(PRINTED);
const remember = (k) => { printed.add(k); fs.writeFileSync(PRINTED, JSON.stringify([...printed].slice(-2000))); };

// ---------- website ----------
async function api(p, opts = {}) {
  const r = await fetch(cfg.site + p, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { ...auth(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401 && !p.endsWith('/login')) { await login(); return api(p, opts); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
  return data;
}
const auth = () => (cfg.key ? { 'x-printer-key': cfg.key } : { cookie });
async function login() {
  if (cfg.key) { log('This printer setup file is no longer valid. Download a new one from Admin → Settings → Receipt printer.'); process.exit(3); }
  const r = await fetch(cfg.site + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: cfg.password }) });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))).error || 'HTTP ' + r.status;
    if (r.status === 401) { log('Wrong admin password. Delete print-agent.json and start again.'); process.exit(1); }
    throw new Error('Login failed: ' + e);
  }
  cookie = r.headers.get('set-cookie').split(';')[0];
}
const hello = () => api('/api/admin/printer/hello', { body: { ...status, name: os.hostname() } }).catch((e) => log('Could not reach the website:', e.message));

// ---------- ESC/POS ----------
const ESC = 0x1b, GS = 0x1d;
// receipt printers know plain ASCII; swap the few characters we use
const ascii = (s) => String(s ?? '').replace(/₹/g, 'Rs.').replace(/[×✕]/g, 'x').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .normalize('NFKD').replace(/[^\x20-\x7e\n]/g, '');
class Ticket {
  constructor(width) { this.cols = width === 58 ? 32 : 48; this.parts = [Buffer.from([ESC, 0x40])]; }
  raw(...b) { this.parts.push(Buffer.from(b)); return this; }
  align(a) { return this.raw(ESC, 0x61, { left: 0, center: 1, right: 2 }[a]); }
  bold(on) { return this.raw(ESC, 0x45, on ? 1 : 0); }
  size(n) { return this.raw(GS, 0x21, n === 2 ? 0x11 : n === 3 ? 0x01 : 0); } // 2 = double, 3 = tall
  text(s = '') { this.parts.push(Buffer.from(ascii(s) + '\n', 'latin1')); return this; }
  line(ch = '-') { return this.text(ch.repeat(this.cols)); }
  lr(l, r, cols = this.cols) { l = ascii(l); r = ascii(r); const sp = Math.max(1, cols - l.length - r.length); return this.text(l.length + r.length >= cols ? l + '\n' + ' '.repeat(Math.max(0, cols - r.length)) + r : l + ' '.repeat(sp) + r); }
  wrap(s, indent = '') { // word-wrap long lines
    const words = ascii(s).split(' '); let cur = '';
    for (const w of words) { if ((cur + ' ' + w).trim().length > this.cols - indent.length && cur) { this.text(indent + cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
    if (cur) this.text(indent + cur);
    return this;
  }
  cut() { return this.text('\n\n\n').raw(GS, 0x56, 0x42, 0x00); }
  bytes() { return Buffer.concat(this.parts); }
}

const IST = 5.5 * 3600_000, pad = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ist = (t) => new Date(t + IST);
const day = (t) => { const d = ist(t); return `${pad(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`; };
const time = (t) => { const d = ist(t); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const amt = (p) => (p / 100).toFixed(2);
const orderType = (o) => ({ takeaway: 'PARCEL', delivery: 'DELIVERY', dinein: `DINE-IN${o.table_no ? ' - TABLE ' + o.table_no : ''}` })[o.type] || o.type;
const qty = (o) => o.items.reduce((a, l) => a + l.qty, 0);
const payLabel = (o) => o.payment_method === 'cash' ? (o.type === 'delivery' ? 'Cash on delivery' : 'Cash') : o.payment_method === 'upi' ? 'UPI' : 'Online';

function kot(o, changed) {
  const t = new Ticket(settings.printer_width);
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

function bill(o, store) {
  const t = new Ticket(settings.printer_width), c = t.cols;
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

function testPage() {
  const t = new Ticket(settings.printer_width);
  t.align('center').size(2).bold(true).text('DOWN TOWN').size(0).bold(false)
    .text('Printer test').line().align('left')
    .text(`Computer: ${os.hostname()}`).text(`Printer: ${settings.printer_ip}:${settings.printer_port}`)
    .text(`Paper: ${settings.printer_width} mm (${t.cols} characters)`).text('1234567890'.repeat(5).slice(0, t.cols))
    .line().align('center').text('If you can read this, printing works.');
  return t.cut().bytes();
}

// ---------- sending to the printer ----------
function send(bytes) {
  return new Promise((resolve, reject) => {
    if (!settings.printer_ip) return reject(new Error('No printer IP address set in the admin panel'));
    const s = net.createConnection({ host: settings.printer_ip, port: settings.printer_port || 9100 });
    s.setTimeout(8000, () => { s.destroy(); reject(new Error(`Printer at ${settings.printer_ip} did not answer (is it on and on the same Wi-Fi?)`)); });
    s.on('error', (e) => reject(new Error(`Cannot reach the printer at ${settings.printer_ip}:${settings.printer_port} (${e.code || e.message})`)));
    s.on('connect', () => s.end(bytes, () => resolve()));
  });
}
let queue = Promise.resolve();
function print(label, bytes) {
  queue = queue.then(async () => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { await send(bytes); log('Printed', label); status = { ok: true, error: '' }; hello(); return; }
      catch (e) { status = { ok: false, error: e.message }; log('Print failed:', e.message); if (attempt === 1) await new Promise((r) => setTimeout(r, 2000)); }
    }
    hello();
  });
  return queue;
}

// automatic kitchen tickets, as chosen in the admin panel
function autoPrint(o) {
  if (settings.printer_auto === 'new' && o.status === 'new') {
    const key = `${o.id}:new:${o.edits || 0}`;
    if (printed.has(key)) return;
    remember(key); print(`KOT ${o.code}`, kot(o, (o.edits || 0) > 0));
  }
  if (settings.printer_auto === 'accept' && o.status === 'preparing') {
    const key = `${o.id}:accept`;
    if (printed.has(key)) return;
    remember(key); print(`KOT ${o.code}`, kot(o, false));
  }
}

// catch up on orders that arrived while this computer was off or offline
async function catchUp() {
  const { orders } = await api('/api/admin/orders?scope=active');
  if (firstRun && printed.size === 0) { // first start: don't print the whole backlog
    for (const o of orders) { remember(`${o.id}:new:${o.edits || 0}`); remember(`${o.id}:accept`); }
    return;
  }
  orders.forEach(autoPrint);
}

// ---------- live connection to the admin stream ----------
async function listen() {
  const r = await fetch(cfg.site + '/api/admin/stream', { headers: { ...auth(), Accept: 'text/event-stream' } });
  if (r.status === 401) { await login(); return listen(); }
  if (!r.ok) throw new Error('Stream HTTP ' + r.status);
  log('Connected to', cfg.site);
  await catchUp().catch((e) => log('Could not load orders:', e.message));
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = (block.match(/^event: (.*)$/m) || [])[1];
      const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
      if (!ev || !data) continue;
      const d = JSON.parse(data);
      if (ev === 'settings') settings = d;
      else if (ev === 'order') autoPrint(d);
      else if (ev === 'print') {
        if (d.kind === 'test') print('test page', testPage());
        else if (d.kind === 'kot') print(`KOT ${d.order.code}`, kot(d.order, false));
        else if (d.kind === 'bill') print(`Bill ${d.order.code}`, bill(d.order, d.store));
      }
    }
  }
  throw new Error('Stream closed');
}

// ---------- start ----------
log('Down Town print helper starting. Keep this window open.');
if (!cfg.key) await login();
({ settings } = await api('/api/admin/settings'));
log(settings.printer_ip ? `Printer: ${settings.printer_ip}:${settings.printer_port}, ${settings.printer_width} mm, auto print: ${settings.printer_auto}`
  : 'No printer IP set yet. Add it in the admin panel: Settings → Printer.');
// check the printer is reachable (without printing) and tell the website we're here
async function probe() {
  if (!settings.printer_ip) status = { ok: false, error: 'No printer IP address set' };
  else await new Promise((res) => {
    const s = net.createConnection({ host: settings.printer_ip, port: settings.printer_port || 9100 });
    s.setTimeout(4000, () => { s.destroy(); status = { ok: false, error: `Printer at ${settings.printer_ip} did not answer` }; res(); });
    s.on('error', (e) => { status = { ok: false, error: `Cannot reach the printer at ${settings.printer_ip} (${e.code || e.message})` }; res(); });
    s.on('connect', () => { s.end(); status = { ok: true, error: '' }; res(); });
  });
  await hello();
}
await probe();
setInterval(probe, 30_000);
for (;;) {
  try { await listen(); } catch (e) { log('Connection lost:', e.message, '- reconnecting in 5 s'); }
  await new Promise((r) => setTimeout(r, 5000));
}
