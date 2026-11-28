import type { SQLiteDatabase } from 'expo-sqlite';
import { normalizeKey, round2, type ItemRow, type ReceiptRow } from './stats';

export const DB_NAME = 'tilltrack.db';

export interface Receipt {
  id: number;
  store: string | null;
  date: string; // YYYY-MM-DD
  time: string | null; // HH:MM
  subtotal: number | null;
  tax: number | null;
  discount: number | null;
  total: number;
  currency: string;
  payment_method: string | null;
  image_uri: string | null;
  note: string | null;
  source: 'scan' | 'manual';
  vat_included: number;
  receipt_no: string | null;
  method: string | null;
  deleted_at: string | null;
  created_at: string;
}

export interface ReceiptItem {
  id: number;
  receipt_id: number;
  name: string;
  item_key: string;
  category: string;
  quantity: number;
  unit: string | null;
  unit_price: number | null;
  total_price: number;
  pieces: number | null;
}

/** Item before it is saved (from the AI or from the editor). */
export interface DraftItem {
  name: string;
  category: string;
  quantity: number;
  unit: string | null;
  unit_price: number | null;
  total_price: number;
  /** For weighed goods (unit "kg"): how many pieces, e.g. 2 apples weighing 0.65 kg. */
  pieces?: number | null;
}

export interface DraftReceipt {
  store: string | null;
  date: string;
  time: string | null;
  subtotal: number | null;
  tax: number | null;
  discount: number | null;
  total: number;
  currency: string;
  payment_method: string | null;
  image_uri: string | null;
  note: string | null;
  source: 'scan' | 'manual';
  /** true when item prices already include VAT (normal in UAE shops); the VAT amount is then for information only. */
  vat_included?: boolean;
  /** Receipt / invoice number printed on the receipt, used to spot duplicates. */
  receipt_no?: string | null;
  /** How it was added: scan, paste, ai-app, voice or manual. */
  method?: AddMethod;
  items: DraftItem[];
}

export type AddMethod = 'scan' | 'paste' | 'ai-app' | 'voice' | 'manual';

async function addColumn(db: SQLiteDatabase, table: string, column: string, ddl: string) {
  const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) await db.execAsync(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export async function migrate(db: SQLiteDatabase) {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store TEXT,
      date TEXT NOT NULL,
      time TEXT,
      subtotal REAL,
      tax REAL,
      discount REAL,
      total REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'AED',
      payment_method TEXT,
      image_uri TEXT,
      note TEXT,
      source TEXT NOT NULL DEFAULT 'scan',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      item_key TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Other',
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT,
      unit_price REAL,
      total_price REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_receipts_date ON receipts(date);
    CREATE INDEX IF NOT EXISTS idx_items_key ON items(item_key);
    CREATE INDEX IF NOT EXISTS idx_items_receipt ON items(receipt_id);
    CREATE TABLE IF NOT EXISTS scan_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      mode TEXT NOT NULL,
      ms INTEGER NOT NULL,
      ok INTEGER NOT NULL,
      items INTEGER NOT NULL DEFAULT 0,
      message TEXT
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL DEFAULT (datetime('now')),
      action TEXT NOT NULL,
      receipt_id INTEGER,
      store TEXT,
      total REAL,
      items INTEGER,
      detail TEXT
    );
    CREATE TABLE IF NOT EXISTS dup_ignore (
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      PRIMARY KEY (a, b)
    );
    CREATE TABLE IF NOT EXISTS item_types (
      item_key TEXT PRIMARY KEY,
      type TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);
  // Added in build 3
  await addColumn(db, 'items', 'pieces', 'pieces REAL');
  await addColumn(db, 'receipts', 'vat_included', 'vat_included INTEGER NOT NULL DEFAULT 1');
  // Added in build 5
  await addColumn(db, 'receipts', 'receipt_no', 'receipt_no TEXT');
  await addColumn(db, 'receipts', 'method', 'method TEXT');
  await addColumn(db, 'receipts', 'deleted_at', 'deleted_at TEXT');
  // Recently deleted receipts are kept for 30 days, then removed for good.
  await db.runAsync(`DELETE FROM receipts WHERE deleted_at IS NOT NULL AND deleted_at < datetime('now', '-30 days')`);
}

// ---------- receipts ----------

export async function saveReceipt(db: SQLiteDatabase, draft: DraftReceipt, existingId?: number): Promise<number> {
  let id = existingId ?? 0;
  await db.withTransactionAsync(async () => {
    const vals = [
      draft.store?.trim() || null,
      draft.date,
      draft.time,
      draft.subtotal,
      draft.tax,
      draft.discount,
      round2(draft.total),
      draft.currency,
      draft.payment_method,
      draft.image_uri,
      draft.note,
      draft.vat_included === false ? 0 : 1,
      draft.receipt_no?.trim() || null,
    ];
    if (existingId) {
      await db.runAsync(
        `UPDATE receipts SET store=?, date=?, time=?, subtotal=?, tax=?, discount=?, total=?, currency=?,
         payment_method=?, image_uri=?, note=?, vat_included=?, receipt_no=? WHERE id=?`,
        [...vals, existingId],
      );
      await db.runAsync('DELETE FROM items WHERE receipt_id=?', [existingId]);
    } else {
      const res = await db.runAsync(
        `INSERT INTO receipts (store, date, time, subtotal, tax, discount, total, currency, payment_method,
         image_uri, note, vat_included, receipt_no, source, method) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [...vals, draft.source, draft.method ?? (draft.source === 'manual' ? 'manual' : 'scan')],
      );
      id = res.lastInsertRowId;
    }
    for (const it of draft.items) {
      const name = it.name.trim();
      if (!name) continue;
      await db.runAsync(
        `INSERT INTO items (receipt_id, name, item_key, category, quantity, unit, unit_price, total_price, pieces)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [id, name, normalizeKey(name), it.category, it.quantity, it.unit, it.unit_price, round2(it.total_price), it.pieces ?? null],
      );
    }
  });
  if (draft.note !== 'Sample data') {
    const action = existingId ? 'edited' : METHOD_ACTION[draft.method ?? (draft.source === 'manual' ? 'manual' : 'scan')];
    await logActivity(db, action, id, draft);
  }
  return id;
}

const METHOD_ACTION: Record<AddMethod, string> = {
  scan: 'scanned',
  paste: 'pasted',
  'ai-app': 'imported',
  voice: 'voice',
  manual: 'typed',
};

// ---------- history ----------

export interface ActivityEntry {
  id: number;
  at: string;
  action: string;
  receipt_id: number | null;
  store: string | null;
  total: number | null;
  items: number | null;
  detail: string | null;
}

export async function logActivity(
  db: SQLiteDatabase,
  action: string,
  receiptId: number | null,
  r: { store?: string | null; total?: number | null; items?: unknown[] | number | null; date?: string },
  detail?: string | null,
) {
  const n = Array.isArray(r.items) ? r.items.length : (r.items ?? null);
  await db
    .runAsync('INSERT INTO activity (action, receipt_id, store, total, items, detail) VALUES (?,?,?,?,?,?)', [
      action,
      receiptId,
      r.store ?? null,
      r.total ?? null,
      n,
      detail ?? (r.date ? `for ${shortDay(r.date)}` : null),
    ])
    .catch(() => {});
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function shortDay(iso: string) {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MON[(m || 1) - 1]}`;
}

export async function listActivity(db: SQLiteDatabase, limit = 200) {
  return db.getAllAsync<ActivityEntry & { deleted_at: string | null; exists_: number }>(
    `SELECT a.*, r.deleted_at, CASE WHEN r.id IS NULL THEN 0 ELSE 1 END AS exists_
     FROM activity a LEFT JOIN receipts r ON r.id = a.receipt_id
     ORDER BY a.id DESC LIMIT ?`,
    [limit],
  );
}

export async function listDeleted(db: SQLiteDatabase) {
  return db.getAllAsync<Receipt & { item_count: number }>(
    `SELECT r.*, (SELECT COUNT(*) FROM items i WHERE i.receipt_id=r.id) AS item_count
     FROM receipts r WHERE r.deleted_at IS NOT NULL ORDER BY r.deleted_at DESC`,
  );
}

export async function restoreReceipt(db: SQLiteDatabase, id: number) {
  await db.runAsync('UPDATE receipts SET deleted_at = NULL WHERE id = ?', [id]);
  const r = await db.getFirstAsync<Receipt>('SELECT * FROM receipts WHERE id=?', [id]);
  if (r) await logActivity(db, 'restored', id, { store: r.store, total: r.total, date: r.date });
}

/** Removes a receipt for good (used for "Delete forever"); returns its photo so it can be removed too. */
export async function purgeReceipt(db: SQLiteDatabase, id: number): Promise<string | null> {
  const r = await db.getFirstAsync<Receipt>('SELECT * FROM receipts WHERE id=?', [id]);
  await db.runAsync('DELETE FROM receipts WHERE id=?', [id]);
  return r?.image_uri ?? null;
}

/** Moves a receipt to Recently deleted (kept 30 days, can be restored). */
export async function deleteReceipt(db: SQLiteDatabase, id: number, reason = 'deleted') {
  const r = await db.getFirstAsync<Receipt>('SELECT * FROM receipts WHERE id=?', [id]);
  await db.runAsync(`UPDATE receipts SET deleted_at = datetime('now') WHERE id=?`, [id]);
  if (r) {
    const n = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM items WHERE receipt_id=?', [id]);
    await logActivity(db, reason, id, { store: r.store, total: r.total, items: n?.n ?? null, date: r.date });
  }
}

export async function getReceipt(db: SQLiteDatabase, id: number) {
  const receipt = await db.getFirstAsync<Receipt>('SELECT * FROM receipts WHERE id=?', [id]);
  if (!receipt) return null;
  const items = await db.getAllAsync<ReceiptItem>('SELECT * FROM items WHERE receipt_id=? ORDER BY id', [id]);
  return { receipt, items };
}

export async function listReceipts(db: SQLiteDatabase) {
  return db.getAllAsync<Receipt & { item_count: number }>(
    `SELECT r.*, (SELECT COUNT(*) FROM items i WHERE i.receipt_id=r.id) AS item_count
     FROM receipts r WHERE r.deleted_at IS NULL ORDER BY r.date DESC, r.id DESC`,
  );
}

/** Saved receipts within a few days of a date, with their items, for the duplicate check. */
export async function receiptsNear(db: SQLiteDatabase, date: string, days = 2, excludeId?: number) {
  const rs = await db.getAllAsync<Receipt>(
    `SELECT * FROM receipts WHERE deleted_at IS NULL AND id <> ? AND date BETWEEN date(?, ?) AND date(?, ?)`,
    [excludeId ?? -1, date, `-${days} days`, date, `+${days} days`],
  );
  return attachItems(db, rs);
}

/** Every saved receipt with its items (for "Find duplicates" and backups). */
export async function allReceiptsWithItems(db: SQLiteDatabase) {
  const rs = await db.getAllAsync<Receipt>('SELECT * FROM receipts WHERE deleted_at IS NULL ORDER BY date, id');
  return attachItems(db, rs);
}

async function attachItems(db: SQLiteDatabase, rs: Receipt[]) {
  if (!rs.length) return [];
  const items = await db.getAllAsync<ReceiptItem>(`SELECT * FROM items WHERE receipt_id IN (${rs.map(() => '?').join(',')}) ORDER BY id`, rs.map((r) => r.id));
  const by = new Map<number, ReceiptItem[]>();
  for (const it of items) by.set(it.receipt_id, [...(by.get(it.receipt_id) ?? []), it]);
  return rs.map((r) => ({ ...r, items: by.get(r.id) ?? [] }));
}

export async function ignoredPairs(db: SQLiteDatabase): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ a: number; b: number }>('SELECT a, b FROM dup_ignore');
  return new Set(rows.map((r) => `${r.a}-${r.b}`));
}

export async function ignorePair(db: SQLiteDatabase, a: number, b: number) {
  await db.runAsync('INSERT OR IGNORE INTO dup_ignore (a, b) VALUES (?, ?)', [Math.min(a, b), Math.max(a, b)]);
}

// ---------- rows for statistics ----------

export async function allReceiptRows(db: SQLiteDatabase): Promise<ReceiptRow[]> {
  return db.getAllAsync<ReceiptRow>('SELECT id, store, date, total, tax, vat_included FROM receipts WHERE deleted_at IS NULL');
}

export async function allItemRows(db: SQLiteDatabase): Promise<ItemRow[]> {
  return db.getAllAsync<ItemRow>(
    `SELECT i.id, i.receipt_id, i.name, i.item_key, i.category, i.quantity, i.unit, i.unit_price, i.total_price,
            r.date, r.store
     FROM items i JOIN receipts r ON r.id = i.receipt_id WHERE r.deleted_at IS NULL`,
  );
}

export async function renameItemKey(db: SQLiteDatabase, fromKey: string, newName: string) {
  const name = newName.trim();
  if (!name) return;
  await db.runAsync('UPDATE items SET name=?, item_key=? WHERE item_key=?', [name, normalizeKey(name), fromKey]);
}

export async function setItemKeyCategory(db: SQLiteDatabase, key: string, category: string) {
  await db.runAsync('UPDATE items SET category=? WHERE item_key=?', [category, key]);
}

export async function clearAll(db: SQLiteDatabase) {
  await db.execAsync('DELETE FROM items; DELETE FROM receipts; DELETE FROM activity; DELETE FROM dup_ignore;');
}

// ---------- CSV ----------

function csvCell(v: unknown): string {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function exportCsv(db: SQLiteDatabase): Promise<string> {
  const rows = await db.getAllAsync<Record<string, unknown>>(
    `SELECT r.date, r.time, r.store, i.name AS item, i.category, i.quantity, i.unit, i.pieces, i.unit_price, i.total_price,
            r.total AS receipt_total, r.tax AS receipt_vat, r.vat_included, r.currency, r.payment_method, r.id AS receipt_id
     FROM items i JOIN receipts r ON r.id=i.receipt_id WHERE r.deleted_at IS NULL ORDER BY r.date, r.id, i.id`,
  );
  const header = [
    'date', 'time', 'store', 'item', 'category', 'quantity', 'unit', 'pieces', 'unit_price', 'total_price',
    'receipt_total', 'receipt_vat', 'vat_included', 'currency', 'payment_method', 'receipt_id',
  ];
  return [header.join(','), ...rows.map((r) => header.map((h) => csvCell(r[h])).join(','))].join('\n');
}

// ---------- sample data ----------

export async function loadSampleData(db: SQLiteDatabase, receipts: DraftReceipt[]) {
  for (const r of receipts) await saveReceipt(db, r);
}

export async function removeSampleData(db: SQLiteDatabase, note: string) {
  await db.runAsync('DELETE FROM receipts WHERE note = ?', [note]);
}

export async function countSampleReceipts(db: SQLiteDatabase, note: string) {
  const r = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM receipts WHERE note = ? AND deleted_at IS NULL', [note]);
  return r?.n ?? 0;
}

// ---------- scan log (helps work out why a scan was slow or failed) ----------

export interface ScanLogEntry {
  id: number;
  created_at: string;
  mode: string;
  ms: number;
  ok: number;
  items: number;
  message: string | null;
}

export async function logScan(db: SQLiteDatabase, e: { mode: string; ms: number; ok: boolean; items: number; message?: string | null }) {
  await db.runAsync('INSERT INTO scan_log (mode, ms, ok, items, message) VALUES (?,?,?,?,?)', [e.mode, Math.round(e.ms), e.ok ? 1 : 0, e.items, e.message ?? null]);
  await db.runAsync('DELETE FROM scan_log WHERE id NOT IN (SELECT id FROM scan_log ORDER BY id DESC LIMIT 30)');
}

export async function recentScans(db: SQLiteDatabase, n = 10) {
  return db.getAllAsync<ScanLogEntry>('SELECT * FROM scan_log ORDER BY id DESC LIMIT ?', [n]);
}

// ---------- history used for suggestions, naming and categories ----------

export interface KnownItem {
  name: string;
  item_key: string;
  category: string;
  last_price: number | null;
  unit: string | null;
  times: number;
  last_date: string;
}

/** Every product bought before, most frequent first, with its latest price. */
export async function knownItems(db: SQLiteDatabase): Promise<KnownItem[]> {
  return db.getAllAsync<KnownItem>(
    `SELECT i.name, i.item_key, i.category, i.unit,
            COALESCE(i.unit_price, CASE WHEN i.quantity > 0 THEN i.total_price / i.quantity END) AS last_price,
            g.times, g.last_date
     FROM items i
     JOIN receipts r ON r.id = i.receipt_id AND r.deleted_at IS NULL
     JOIN (SELECT i2.item_key, COUNT(*) AS times, MAX(r2.date || printf('%010d', i2.id)) AS last_mark, MAX(r2.date) AS last_date
           FROM items i2 JOIN receipts r2 ON r2.id = i2.receipt_id WHERE i2.total_price > 0 AND r2.deleted_at IS NULL GROUP BY i2.item_key) g
       ON g.item_key = i.item_key AND (r.date || printf('%010d', i.id)) = g.last_mark
     ORDER BY g.times DESC, g.last_date DESC`,
  );
}

export async function recentStores(db: SQLiteDatabase, n = 6): Promise<string[]> {
  const rows = await db.getAllAsync<{ store: string }>(
    `SELECT store FROM receipts WHERE deleted_at IS NULL AND store IS NOT NULL AND TRIM(store) <> ''
     GROUP BY LOWER(store) ORDER BY MAX(date) DESC, COUNT(*) DESC LIMIT ?`,
    [n],
  );
  return rows.map((r) => r.store);
}

// ---------- item types you've set by hand ----------

export async function typeOverrides(db: SQLiteDatabase): Promise<Map<string, string>> {
  const rows = await db.getAllAsync<{ item_key: string; type: string }>('SELECT item_key, type FROM item_types');
  return new Map(rows.map((r) => [r.item_key, r.type]));
}

export async function setItemType(db: SQLiteDatabase, itemKey: string, type: string | null) {
  if (type) await db.runAsync('INSERT OR REPLACE INTO item_types (item_key, type) VALUES (?, ?)', [itemKey, type]);
  else await db.runAsync('DELETE FROM item_types WHERE item_key = ?', [itemKey]);
}
