import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { categories, items, defaultSettings, descriptions, imageFor, MENU_VERSION } from './menu-seed.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
fs.mkdirSync(dir, { recursive: true });

export const db = new DatabaseSync(path.join(dir, 'downtown.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, theme TEXT, sort INTEGER
  );
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id TEXT NOT NULL REFERENCES categories(id),
    name TEXT NOT NULL, veg INTEGER NOT NULL DEFAULT 1,
    variants TEXT NOT NULL, tag TEXT, image TEXT,
    available INTEGER NOT NULL DEFAULT 1, sort INTEGER
  );
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT UNIQUE NOT NULL,
    type TEXT NOT NULL, table_no TEXT,
    name TEXT, phone TEXT, address TEXT, notes TEXT,
    items TEXT NOT NULL,
    subtotal INTEGER NOT NULL, gst INTEGER NOT NULL, delivery_fee INTEGER NOT NULL, total INTEGER NOT NULL,
    payment_method TEXT NOT NULL, payment_status TEXT NOT NULL,
    rzp_order_id TEXT, rzp_payment_id TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS photos (id INTEGER PRIMARY KEY AUTOINCREMENT, mime TEXT NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL);
`);

// Migration: description column (added in v1.1)
if (!db.prepare('PRAGMA table_info(orders)').all().some((c) => c.name === 'upi_ref')) {
  db.exec('ALTER TABLE orders ADD COLUMN upi_ref TEXT');
}
if (!db.prepare('PRAGMA table_info(items)').all().some((c) => c.name === 'description')) {
  db.exec('ALTER TABLE items ADD COLUMN description TEXT');
}

// A new printed menu replaces the old one once (orders keep their own copy of item names and prices).
{
  const v = db.prepare("SELECT value FROM settings WHERE key = 'menu_version'").get()?.value;
  if (v !== MENU_VERSION && db.prepare('SELECT COUNT(*) AS n FROM categories').get().n > 0) {
    db.exec('DELETE FROM items; DELETE FROM categories;');
    // the new menu's prices already include GST
    db.prepare("UPDATE settings SET value = ? WHERE key = 'gst_percent'").run(defaultSettings.gst_percent);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'free_delivery_above'").run(defaultSettings.free_delivery_above);
  }
}

// Seed menu on first run
if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0) {
  const ic = db.prepare('INSERT INTO categories (id, name, icon, theme, sort) VALUES (?, ?, ?, ?, ?)');
  categories.forEach((c, i) => ic.run(c.id, c.name, c.icon, c.theme, i));
  const ii = db.prepare('INSERT INTO items (category_id, name, veg, variants, tag, sort) VALUES (?, ?, ?, ?, ?, ?)');
  items.forEach(([cat, name, veg, variants, tag], i) =>
    ii.run(cat, name, veg, JSON.stringify(variants.map(([label, price]) => ({ label, price }))), tag ?? null, i));
}
// Fill in photos and descriptions for items that don't have one yet (never overwrites admin edits)
{
  const up = db.prepare(`UPDATE items SET description = COALESCE(description, ?), image = COALESCE(image, ?) WHERE name = ?`);
  for (const [, name] of items) up.run(descriptions[name] ?? null, imageFor(name), name);
}

const is = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(defaultSettings)) is.run(k, v);
db.prepare("INSERT INTO settings (key, value) VALUES ('menu_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(MENU_VERSION);

export function getSettings() {
  const s = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
  return {
    is_open: s.is_open === '1',
    delivery_enabled: s.delivery_enabled === '1',
    delivery_fee: Number(s.delivery_fee) || 0,
    free_delivery_above: Number(s.free_delivery_above) || 0,
    min_delivery_order: Number(s.min_delivery_order) || 0,
    gst_percent: Number(s.gst_percent) || 0,
    upi_id: (s.upi_id || '').trim(),
    upi_name: (s.upi_name || '').trim() || 'Down Town',
    cod_enabled: s.cod_enabled === '1',
  };
}

export function setSettings(patch) {
  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in defaultSettings)) continue;
    up.run(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
}

const rowToItem = (r) => ({ ...r, veg: !!r.veg, available: !!r.available, variants: JSON.parse(r.variants) });

export function getMenu() {
  const cats = db.prepare('SELECT * FROM categories ORDER BY sort').all();
  const its = db.prepare('SELECT * FROM items ORDER BY sort, id').all().map(rowToItem);
  return cats.map((c) => ({ ...c, items: its.filter((i) => i.category_id === c.id) }));
}

export function getItem(id) {
  const r = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  return r ? rowToItem(r) : null;
}

export const orderCode = (id) => `DT${1000 + Number(id)}`;

export function rowToOrder(r) {
  if (!r) return null;
  return { ...r, code: orderCode(r.id), items: JSON.parse(r.items) };
}
