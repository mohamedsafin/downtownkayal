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
// (the admin panel's download puts this file's contents here, so the helper is a single file)
import { kot, bill, testPage } from './public/escpos.js';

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

// ---------- tickets (shared with the admin page: public/escpos.js) ----------
const kotTicket = (o, changed) => Buffer.from(kot(o, changed, settings.printer_width));
const billTicket = (o, store) => Buffer.from(bill(o, store, settings.printer_width));
const testTicket = () => Buffer.from(testPage(settings.printer_width, [`Computer: ${os.hostname()}`, `Printer: ${settings.printer_ip}:${settings.printer_port}`]));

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
    remember(key); print(`KOT ${o.code}`, kotTicket(o, (o.edits || 0) > 0));
  }
  if (settings.printer_auto === 'accept' && o.status === 'preparing') {
    const key = `${o.id}:accept`;
    if (printed.has(key)) return;
    remember(key); print(`KOT ${o.code}`, kotTicket(o, false));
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
        if (d.kind === 'test') print('test page', testTicket());
        else if (d.kind === 'kot') print(`KOT ${d.order.code}`, kotTicket(d.order, false));
        else if (d.kind === 'bill') print(`Bill ${d.order.code}`, billTicket(d.order, d.store));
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
