// Backup and restore of everything you've saved (receipts, items, types,
// history and settings), as one small JSON file. Photos aren't included.
// Your AI keys are left out on purpose, so a backup file is safe to keep in the cloud.
// (No phone-only imports here, so it can be tested on a computer.)
import type { SQLiteDatabase } from 'expo-sqlite';
import { loadSettings, saveSettings, type Settings } from './settings';
import { toISODate } from './stats';

const APP = 'TillTrack';
const VERSION = 1;
const SECRET_KEYS: (keyof Settings)[] = ['apiKey', 'geminiKey', 'backupFolder', 'lastAutoBackup'];

export interface BackupFile {
  app: string;
  version: number;
  created_at: string;
  counts: { receipts: number; items: number };
  receipts: Record<string, unknown>[];
  items: Record<string, unknown>[];
  item_types: Record<string, unknown>[];
  activity: Record<string, unknown>[];
  dup_ignore: Record<string, unknown>[];
  settings: Partial<Settings>;
}

export async function buildBackup(db: SQLiteDatabase): Promise<BackupFile> {
  const [receipts, items, item_types, activity, dup_ignore, settings] = await Promise.all([
    db.getAllAsync<Record<string, unknown>>('SELECT * FROM receipts'),
    db.getAllAsync<Record<string, unknown>>('SELECT * FROM items'),
    db.getAllAsync<Record<string, unknown>>('SELECT * FROM item_types'),
    db.getAllAsync<Record<string, unknown>>('SELECT * FROM activity ORDER BY id DESC LIMIT 1000'),
    db.getAllAsync<Record<string, unknown>>('SELECT * FROM dup_ignore'),
    loadSettings(db),
  ]);
  const safe: Partial<Settings> = { ...settings };
  for (const k of SECRET_KEYS) delete safe[k];
  return {
    app: APP,
    version: VERSION,
    created_at: new Date().toISOString(),
    counts: { receipts: receipts.filter((r) => !r.deleted_at).length, items: items.length },
    receipts,
    items,
    item_types,
    activity,
    dup_ignore,
    settings: safe,
  };
}

export function backupFileName(d = new Date()) {
  return `TillTrack-backup-${toISODate(d)}.json`;
}

export function parseBackup(text: string): BackupFile {
  let data: BackupFile;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That file isn't a TillTrack backup.");
  }
  if (data?.app !== APP || !Array.isArray(data.receipts) || !Array.isArray(data.items)) {
    throw new Error("That file isn't a TillTrack backup.");
  }
  if (data.version > VERSION) throw new Error('This backup comes from a newer TillTrack. Update the app first.');
  return data;
}

async function insertRows(db: SQLiteDatabase, table: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = (await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`)).map((c) => c.name);
  for (const r of rows) {
    const keys = Object.keys(r).filter((k) => cols.includes(k));
    if (!keys.length) continue;
    await db.runAsync(
      `INSERT OR REPLACE INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      keys.map((k) => (r[k] ?? null) as string | number | null),
    );
  }
}

/** Replaces everything in the app with the backup. Your AI keys and backup folder stay as they are. */
export async function restoreBackup(db: SQLiteDatabase, data: BackupFile) {
  const current = await loadSettings(db);
  await db.withTransactionAsync(async () => {
    await db.execAsync('DELETE FROM items; DELETE FROM receipts; DELETE FROM item_types; DELETE FROM activity; DELETE FROM dup_ignore;');
    await insertRows(db, 'receipts', data.receipts);
    await insertRows(db, 'items', data.items);
    await insertRows(db, 'item_types', data.item_types ?? []);
    await insertRows(db, 'activity', data.activity ?? []);
    await insertRows(db, 'dup_ignore', data.dup_ignore ?? []);
  });
  const keep: Partial<Settings> = {};
  for (const k of SECRET_KEYS) (keep as Record<string, unknown>)[k] = current[k];
  await saveSettings(db, { ...current, ...data.settings, ...keep });
  await db.runAsync('INSERT INTO activity (action, detail) VALUES (?, ?)', [
    'restored-backup',
    `${data.counts?.receipts ?? data.receipts.length} receipts from a backup made ${data.created_at.slice(0, 10)}`,
  ]);
}

