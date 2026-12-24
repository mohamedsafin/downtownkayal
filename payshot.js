// UPI payment screenshot check.
// The customer uploads the "payment successful" screenshot from their UPI app. The server reads it (OCR) and checks it
// against the order stored in the database: merchant name, UPI ID, exact amount, exact order ID in the payment note,
// success status, and that the same screenshot or UPI transaction was not used for another order.
// A screenshot is never proof that money arrived: passing orders still reach the kitchen as "Unpaid" until staff see
// the money in their UPI app and tap "Payment received". Anything that looks edited is flagged for staff.
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';
import { db, types, orderCode } from './db.js';

sharp.cache(false);
sharp.concurrency(1);

await db.exec(`CREATE TABLE IF NOT EXISTS pay_shots (
  id ${types.ID},
  order_id INTEGER NOT NULL,
  mime TEXT NOT NULL,
  data ${types.BYTES} NOT NULL,
  sha256 TEXT NOT NULL,
  dhash TEXT NOT NULL,
  state TEXT NOT NULL,
  result TEXT,
  ocr_text TEXT,
  created_at ${types.TIME} NOT NULL
)`);
await db.exec('CREATE INDEX IF NOT EXISTS idx_pay_shots_order ON pay_shots(order_id)');
await db.exec('CREATE INDEX IF NOT EXISTS idx_pay_shots_sha ON pay_shots(sha256)');

// ---------- OCR worker (one at a time; closed after 10 idle minutes to free memory) ----------
const LANG = path.join(path.dirname(fileURLToPath(import.meta.url)), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int');
let worker = null, idle = null, queue = Promise.resolve();
async function getWorker() {
  worker ??= createWorker('eng', 1, { langPath: LANG, cachePath: os.tmpdir(), gzip: true });
  clearTimeout(idle);
  idle = setTimeout(async () => { const w = await worker; worker = null; w.terminate().catch(() => {}); }, 10 * 60_000);
  return worker;
}
async function ocr(png) {
  const w = await getWorker();
  await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const { data } = await w.recognize(png);
  return { text: data.text || '', conf: Math.round(data.confidence || 0) };
}

// ---------- image helpers ----------
const SOFTWARE_EDITORS = /photoshop|snapseed|picsart|lightroom|gimp|canva|pixlr|meitu|polarr|vsco|editor|airbrush|facetune|fotor|inshot/i;

// 64-bit difference hash, stored with each upload for later investigation
async function dHash(buf) {
  const px = await sharp(buf).rotate().grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? '1' : '0';
  return BigInt('0b' + bits).toString(16).padStart(16, '0');
}

// Two differently prepared copies, read separately; their answers must agree
async function prepare(buf) {
  let base = sharp(buf).rotate().resize({ width: 1000 }).grayscale();
  const dark = (await base.clone().stats()).channels[0].mean < 110; // dark-mode screenshot
  if (dark) base = base.negate();
  const a = await base.clone().normalize().png().toBuffer();
  const b = await base.clone().resize({ width: 1240 }).normalize().sharpen().threshold(165).png().toBuffer();
  return [a, b];
}

// ---------- reading the text ----------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lettersOnly = (s) => s.toUpperCase().replace(/0/g, 'O').replace(/[^A-Z]/g, '');
const digitsFix = (s) => s.toUpperCase().replace(/[OQD]/g, '0').replace(/[IL|!]/g, '1').replace(/S/g, '5').replace(/Z/g, '2').replace(/B/g, '8');

function readFields(text, expect) {
  const T = text.replace(/\r/g, '');
  const U = T.toUpperCase();
  const lines = T.split('\n').map((l) => l.trim()).filter(Boolean);

  // merchant name, e.g. "To MMA FOODS"
  const want = lettersOnly(expect.merchant);
  const merchantLine = lines.find((l) => lettersOnly(l).includes(want)) || null;

  // UPI ID, e.g. 7933046183@indianbk ("@" is sometimes read as © or dropped, spaces creep in)
  const [local, handle] = expect.upi.toLowerCase().split('@');
  const upiRe = new RegExp(esc(local) + '\\s*[@©®&a(]?\\s*' + esc(handle) + '(?![a-z])', 'i');
  const upiLine = lines.find((l) => upiRe.test(l.toLowerCase().replace(/\s+/g, ''))) || null;
  const anyUpi = [...T.matchAll(/([a-z0-9._-]{3,})\s*@\s*([a-z]{2,})/gi)].map((m) => `${m[1]}@${m[2]}`.toLowerCase());
  // Many apps hide most of the ID and show only its last 4 characters, e.g. XXXXXX6183 or ••••6183
  const last4 = local.replace(/[^a-z0-9]/g, '').slice(-4);
  const maskRe = last4.length === 4 ? new RegExp('(?:[x*•·●∙°.\\-_]\\s*){2,}' + esc(last4) + '(?![a-z0-9])', 'i') : null;
  // OCR often turns the hiding dots into letters or digits ("cesses6183@indianbk", "226183@indianbk") or drops them
  // ("6183@indianbk"): same bank handle, same last 4, and shorter than the real ID means a hidden copy of it
  const cleanLocal = local.replace(/[^a-z0-9]/g, '');
  const hiddenCopy = (u) => { const [l, h] = u.split('@'); const c = (l || '').replace(/[^a-z0-9]/g, '');
    return h === handle && last4.length === 4 && c.endsWith(last4) && c.length < cleanLocal.length; };
  const maskedLine = (!upiLine && maskRe && lines.find((l) => maskRe.test(l)))
    || (!upiLine && lines.find((l) => [...l.matchAll(/([a-z0-9._-]{3,})\s*@\s*([a-z]{2,})/gi)].some((m) => hiddenCopy(`${m[1]}@${m[2]}`.toLowerCase())))) || null;

  // amounts: a number alone on its line (the big amount) or with ₹ / Rs / INR in front
  // "Strong" amounts come with words that say they are the payment ("Payment of ₹1 completed", "Paid ₹240") or a
  // ₹ sign; a bare number on its own line (the big amount) is only used when no strong amount was read.
  const NUM = '([0-9][0-9,]{0,8}(?:\\.[0-9]{1,2})?)(?![0-9])';
  const strong = new Set(), loose = new Set();
  for (const l of lines) {
    for (const m of l.matchAll(new RegExp('(?:PAYMENT\\s+OF|PAID|AMOUNT|SENT)\\s*:?\\s*(?:[₹%=&¥*?]|RS\\.?|INR)?\\s*' + NUM, 'gi'))) strong.add(m[1]);
    for (const m of l.matchAll(new RegExp('(?:₹|\\bRS\\.?|\\bINR)\\s*' + NUM, 'gi'))) strong.add(m[1]);
    // skip bank-account lines and numbers with a leading 0 (last digits of an account, e.g. "0751")
    if (/BANK|A\/C|ACCOUNT|XX/i.test(l)) continue;
    const alone = l.match(/^(?:[₹%=&¥*]|RS\.?|INR)?\s*([1-9][0-9,]{0,8}(?:\.[0-9]{1,2})?)$/i);
    if (alone) loose.add(alone[1]);
  }
  const toVals = (set) => [...set].map((a) => Number(a.replace(/,/g, ''))).filter((n) => n > 0 && n < 1e7);
  const strongVals = toVals(strong);
  const amountVals = toVals(new Set([...strong, ...loose]));

  // order IDs written as DT + digits (O/I/S read for 0/1/5 are corrected inside the number only)
  const ids = new Set();
  for (const m of U.matchAll(/(?:^|[^A-Z0-9])[D0O]\s?T\s?[-#:]?\s?([0-9OIL|SZBQ]{3,7})(?![0-9])/g)) {
    const num = digitsFix(m[1]);
    if (/^\d{4,7}$/.test(num)) ids.add('DT' + num);
  }
  const noteLine = lines.find((l) => /DOWN\s*TOWN|ORDER/i.test(l) && /[D0O]\s?T\s?\S{3,}/i.test(l)) || lines.find((l) => /ORDER/i.test(l)) || null;

  // payment status
  const bad = U.match(/\b(FAILED|FAILURE|UNSUCCESSFUL|PENDING|PROCESSING|DECLINED|CANCELL?ED|REFUND(?:ED)?|IN PROGRESS|REVERSED|EXPIRED)\b/);
  const good = U.match(/\b(COMPLETED|SUCCESSFUL(?:LY)?|SUCCESS|PAID|PAYMENT DONE|SENT)\b/);

  // UPI transaction ID / UTR: 12 digits next to its label
  const utrM = U.match(/(?:UPI\s*(?:TRANSACTION|TXN|REF(?:ERENCE)?)|UTR|TRANSACTION\s*ID|REF(?:ERENCE)?\s*NO)[^0-9]{0,24}([0-9OIL| ]{12,16})/);
  const utr = utrM ? digitsFix(utrM[1]).replace(/\D/g, '').slice(0, 12) : null;

  // payment date, e.g. "23 Dec 2026"
  const dm = U.match(/\b(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*,?\s*(20\d\d)\b/);
  const date = dm ? new Date(`${dm[2]} ${dm[1]} ${dm[3]} 12:00 GMT+0530`) : null;

  return {
    merchantLine, upiLine, maskedLine, last4, anyUpi, hiddenUpis: anyUpi.filter(hiddenCopy), amountVals, strongVals, ids: [...ids], noteLine,
    status: bad ? bad[1] : good ? good[1] : null, statusOk: !!good && !bad,
    utr: utr && utr.length === 12 ? utr : null, date: date && !isNaN(date) ? date : null,
  };
}

// ---------- the full check ----------
export async function verify(shotId) {
  const shot = await db.get('SELECT * FROM pay_shots WHERE id = ?', shotId);
  const order = await db.get('SELECT * FROM orders WHERE id = ?', shot.order_id);
  const settings = Object.fromEntries((await db.all("SELECT key, value FROM settings WHERE key IN ('upi_id','upi_merchant_name')")).map((r) => [r.key, r.value]));
  // everything we compare against comes from the server, never from the browser
  const expect = {
    code: orderCode(order.id),
    amount: order.total / 100,
    merchant: (settings.upi_merchant_name || 'MMA FOODS').trim(),
    upi: (settings.upi_id || '').trim().toLowerCase(),
  };
  const buf = Buffer.from(shot.data);
  const warnings = [];

  const meta = await sharp(buf).metadata();
  if (meta.exif) {
    const ex = meta.exif.toString('latin1');
    if (SOFTWARE_EDITORS.test(ex)) warnings.push('The image was saved by a photo-editing app.');
    if (/\b(Canon|NIKON|SONY|FUJIFILM|OLYMPUS)\b/.test(ex)) warnings.push('This looks like a camera photo, not a screenshot.');
  }
  const h = meta.autoOrient?.height || meta.height, w = meta.autoOrient?.width || meta.width;
  if (h / w < 1.3) warnings.push('Unusual shape for a phone screenshot (cropped or wide).');

  const [pa, pb] = await prepare(buf);
  const r1 = await ocr(pa);
  const r2 = await ocr(pb);
  const f1 = readFields(r1.text, expect), f2 = readFields(r2.text, expect);
  const conf = Math.max(r1.conf, r2.conf);
  if (conf < 55) warnings.push('The text in the screenshot is hard to read.');

  // combine both readings: a value counts if either reading found it; any wrong value found in either fails
  const ids = [...new Set([...f1.ids, ...f2.ids])];
  const otherIds = ids.filter((i) => i !== expect.code);
  // OCR sometimes reads the ₹ sign as 3, 2 or 7 ("₹140" -> "3140"). Drop such a value when the
  // other reading found the same number without that first digit.
  const fixRupee = (mine, other) => mine.filter((v) => {
    const t = String(v);
    return !(/^[237]\d/.test(t) && other.includes(Number(t.slice(1))));
  });
  if (f1.strongVals.length || f2.strongVals.length) { f1.amountVals = f1.strongVals; f2.amountVals = f2.strongVals; }
  const a1 = fixRupee(f1.amountVals, f2.amountVals), a2 = fixRupee(f2.amountVals, f1.amountVals);
  f1.amountVals = a1; f2.amountVals = a2;
  const amountsAll = [...new Set([...a1, ...a2])];
  const amountHit = amountsAll.some((a) => Math.abs(a - expect.amount) < 0.001);
  const merchantHit = !!(f1.merchantLine || f2.merchantLine);
  const fullUpi = !!(f1.upiLine || f2.upiLine);
  const maskedUpi = !fullUpi && !!(f1.maskedLine || f2.maskedLine);
  const upiHit = fullUpi || maskedUpi;
  const otherUpis = [...new Set([...f1.anyUpi, ...f2.anyUpi])].filter((u) => u.replace(/[^a-z0-9]/g, '') !== expect.upi.replace(/[^a-z0-9]/g, '')
    && !(maskedUpi && u.split('@')[0].replace(/[^a-z0-9]/g, '').endsWith(f1.last4)) && !f1.hiddenUpis.includes(u) && !f2.hiddenUpis.includes(u));
  const statusBad = [f1.status, f2.status].find((s) => s && !['COMPLETED', 'SUCCESSFUL', 'SUCCESSFULLY', 'SUCCESS', 'PAID', 'PAYMENT DONE', 'SENT'].includes(s));
  const statusOk = (f1.statusOk || f2.statusOk) && !statusBad;
  const utr = f1.utr || f2.utr;

  // the two readings should agree with each other
  if (f1.ids.length && f2.ids.length && f1.ids.join() !== f2.ids.join()) warnings.push('The order number reads differently in two passes.');
  if (f1.amountVals.length && f2.amountVals.length && !f1.amountVals.some((a) => f2.amountVals.includes(a))) warnings.push('The amount reads differently in two passes.');
  if (amountsAll.filter((a) => Math.abs(a - expect.amount) >= 0.001).length && amountHit) warnings.push('More than one amount is visible.');

  // payment date should be on or after the order day
  const date = f1.date || f2.date;
  if (date) {
    const orderDay = new Date(new Date(order.created_at).toDateString()).getTime() - 24 * 3600_000;
    if (date.getTime() < orderDay) warnings.push(`The payment date (${date.toDateString()}) is before this order was placed.`);
  }

  // Duplicates: the same image file, or the same UPI transaction ID, used for a different order.
  // (Payment screens all share one layout, so "looks similar" can't tell customers apart; a re-saved or cropped
  // copy still carries the same transaction ID and the other order's number, which the order ID check rejects.)
  const dupFile = await db.get('SELECT order_id FROM pay_shots WHERE sha256 = ? AND order_id != ? LIMIT 1', shot.sha256, order.id);
  const dupUtr = utr ? (await db.get('SELECT id FROM orders WHERE upi_ref = ? AND id != ? LIMIT 1', utr, order.id)
    || await db.get(`SELECT order_id FROM pay_shots WHERE order_id != ? AND state = 'done' AND result LIKE ? LIMIT 1`, order.id, `%"utr":"${utr}"%`)) : null;
  const dupOf = dupFile || dupUtr;


  const checks = [
    { key: 'merchant', label: 'Merchant name', ok: merchantHit,
      detail: merchantHit ? expect.merchant : `"${expect.merchant}" not found` },
    { key: 'upi', label: 'UPI ID', ok: upiHit,
      detail: maskedUpi ? `Ends in ${f1.last4} (rest hidden by the app)` : upiHit ? expect.upi : otherUpis.length ? `Paid to ${otherUpis[0]}, not ${expect.upi}` : `not visible. Scroll down in your UPI app until the line with …${expect.upi.split('@')[0].slice(-4)}@${expect.upi.split('@')[1]} shows, then take the screenshot` },
    { key: 'amount', label: 'Payment amount', ok: amountHit,
      detail: amountHit ? `₹${expect.amount}` : amountsAll.length ? `Shows ₹${amountsAll[0]}, order total is ₹${expect.amount}` : `₹${expect.amount} not found` },
    { key: 'order', label: 'Order ID', ok: ids.includes(expect.code) && !otherIds.length,
      detail: otherIds.length ? `Screenshot is for ${otherIds[0]}, not ${expect.code}` : ids.includes(expect.code) ? expect.code : `${expect.code} not found in the payment note` },
    { key: 'status', label: 'Payment status', ok: statusOk,
      detail: statusBad ? `Payment is ${statusBad.toLowerCase()}` : statusOk ? 'Successful' : 'No "successful" or "completed" status found' },
    { key: 'duplicate', label: 'Duplicate check', ok: !dupOf,
      detail: dupOf ? 'This payment was already used for another order' : 'Not used before' },
  ];
  const pass = checks.every((c) => c.ok);

  let message = pass ? 'All checks passed.' : 'This screenshot does not match your order.';
  const failed = checks.find((c) => !c.ok);
  if (otherIds.length) message = `Incorrect Order ID. Your uploaded payment screenshot does not match your current Down Town order ${expect.code}. Please upload the correct payment screenshot.`;
  else if (failed?.key === 'duplicate') message = 'This payment screenshot was already used for another order. Please upload the screenshot of the payment you made for this order.';
  else if (failed?.key === 'status') message = 'This payment is not marked as successful. Upload the screenshot once the payment shows Completed / Successful.';
  else if (failed) message = `${failed.label}: ${failed.detail}. Please upload the correct payment screenshot.`;

  const result = {
    pass, checks, warnings, message,
    review: warnings.length > 0,
    extracted: {
      merchant: f1.merchantLine || f2.merchantLine,
      upi: f1.upiLine || f2.upiLine || f1.maskedLine || f2.maskedLine || otherUpis[0] || null,
      amount: amountsAll.length ? amountsAll.join(', ') : null,
      note: f1.noteLine || f2.noteLine,
      orderId: ids.join(', ') || null,
      status: f1.status || f2.status,
      utr, date: date ? date.toDateString() : null, confidence: conf,
    },
    expected: { orderId: expect.code, amount: expect.amount, merchant: expect.merchant, upi: expect.upi },
  };
  // only if still current: the customer may have changed the order (and its amount) meanwhile
  await db.run(`UPDATE pay_shots SET state = ?, result = ?, ocr_text = ? WHERE id = ? AND state = 'checking'`,
    'done', JSON.stringify(result), (r1.text + '\n----\n' + r2.text).slice(0, 8000), shotId);
  return result;
}

// Store an upload and check it in the background (OCR can take a while on small servers)
export async function saveShot(order, buf, mime) {
  const meta = await sharp(buf, { limitInputPixels: 40e6 }).metadata(); // throws on files that are not real images
  if (!meta.width || meta.width < 300 || meta.height < 400) throw Object.assign(new Error('This image is too small to read. Please upload the full screenshot.'), { status: 400 });
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const dh = await dHash(buf);
  const id = await db.insert('INSERT INTO pay_shots (order_id, mime, data, sha256, dhash, state, created_at) VALUES (?,?,?,?,?,?,?)',
    order.id, mime, buf, sha, dh, 'checking', Date.now());
  queue = queue.then(() => withTimeout(verify(id), 120_000)).catch(async (e) => {
    console.warn('screenshot check failed:', e.message);
    await db.run(`UPDATE pay_shots SET state = ?, result = ? WHERE id = ? AND state = 'checking'`, 'error',
      JSON.stringify({ pass: false, message: 'We could not read this screenshot. Please try again, or upload a clearer screenshot.' }), id).catch(() => {});
  });
  return id;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);

export async function latestShot(orderId) {
  const r = await db.get(`SELECT id, state, result, created_at FROM pay_shots WHERE order_id = ? AND state != 'stale' ORDER BY id DESC LIMIT 1`, orderId);
  return r ? { id: Number(r.id), state: r.state, result: r.result ? JSON.parse(r.result) : null, created_at: Number(r.created_at) } : null;
}

export async function shotCount(orderId) {
  return (await db.get(`SELECT COUNT(*) AS n FROM pay_shots WHERE order_id = ? AND state != 'stale'`, orderId)).n;
}

// After the customer changes the order, earlier screenshots no longer match it: keep them for the record only.
export async function staleShots(orderId) {
  await db.run(`UPDATE pay_shots SET state = 'stale' WHERE order_id = ?`, orderId);
}

export async function getShot(id) {
  const r = await db.get('SELECT id, order_id, mime, data, state, result, created_at FROM pay_shots WHERE id = ?', id);
  return r && { ...r, id: Number(r.id), order_id: Number(r.order_id), result: r.result ? JSON.parse(r.result) : null };
}
