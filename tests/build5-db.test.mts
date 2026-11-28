import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { migrate, saveReceipt, deleteReceipt, restoreReceipt, listActivity, listDeleted, allReceiptRows, receiptsNear, purgeReceipt } from '../src/lib/db.ts';
import { buildBackup, parseBackup, restoreBackup } from '../src/lib/backupCore.ts';
import { saveSettings, loadSettings, DEFAULT_SETTINGS } from '../src/lib/settings.ts';
import { bestDuplicate } from '../src/lib/duplicates.ts';
function shim() {
  const raw = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql: string) => raw.exec(sql.replace(/PRAGMA journal_mode = WAL;/, '')),
    getAllAsync: async (sql: string, p: any[] = []) => raw.prepare(sql).all(...p),
    getFirstAsync: async (sql: string, p: any[] = []) => raw.prepare(sql).get(...p) ?? null,
    runAsync: async (sql: string, p: any[] = []) => { const r = raw.prepare(sql).run(...p); return { lastInsertRowId: Number(r.lastInsertRowid), changes: r.changes }; },
    withTransactionAsync: async (fn: () => Promise<void>) => { raw.exec('BEGIN'); try { await fn(); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; } },
  } as any;
}
const db = shim();
await migrate(db);
const base = { store: 'Lulu', date: '2026-11-20', time: null, subtotal: null, tax: 0.5, discount: null, total: 10.5, currency: 'AED', payment_method: null, image_uri: null, note: null, source: 'scan' as const, vat_included: true, receipt_no: 'INV-77', method: 'scan' as const,
  items: [{ name: 'Milk', category: 'Dairy & Eggs', quantity: 1, unit: null, unit_price: 6.5, total_price: 6.5 }, { name: 'Bread', category: 'Bakery', quantity: 1, unit: null, unit_price: 4, total_price: 4 }] };
const id1 = await saveReceipt(db, base);
const id2 = await saveReceipt(db, { ...base, store: 'Carrefour', receipt_no: null, total: 33, items: [{ name: 'Rice', category: 'Groceries', quantity: 1, unit: null, unit_price: 33, total_price: 33 }], method: 'voice' });
await saveReceipt(db, { ...base, total: 11 }, id1); // edit
// duplicate check against saved
const near = await receiptsNear(db, '2026-11-21', 2);
const m = bestDuplicate({ store: 'Lulu Hyper', date: '2026-11-21', total: 99, receipt_no: 'inv-77', items: [] }, near);
assert.equal(m?.receipt.id, id1); assert.equal(m?.score, 1);
console.log('ok  duplicate found by receipt number among saved receipts');
// soft delete + restore
await deleteReceipt(db, id2);
assert.equal((await allReceiptRows(db)).length, 1);
assert.equal((await listDeleted(db)).length, 1);
await restoreReceipt(db, id2);
assert.equal((await allReceiptRows(db)).length, 2);
console.log('ok  delete moves to Recently deleted, restore brings it back');
const acts = (await listActivity(db)).map((a: any) => a.action);
assert.deepEqual(acts, ['restored', 'deleted', 'edited', 'voice', 'scanned']);
console.log('ok  history:', acts.reverse().join(' → '));
// backup → wipe → restore
await saveSettings(db, { ...DEFAULT_SETTINGS, geminiKey: 'SECRET', currency: 'AED', monthlyBudget: 1500 });
const bk = await buildBackup(db);
const text = JSON.stringify(bk);
assert.ok(!text.includes('SECRET'), 'AI key must not be in the backup');
const db2 = shim(); await migrate(db2);
await saveSettings(db2, { ...DEFAULT_SETTINGS, geminiKey: 'NEWPHONEKEY' });
await restoreBackup(db2, parseBackup(text));
const rows = await allReceiptRows(db2);
assert.equal(rows.length, 2);
const s2 = await loadSettings(db2);
assert.equal(s2.monthlyBudget, 1500); assert.equal(s2.geminiKey, 'NEWPHONEKEY');
const acts2 = (await listActivity(db2)).map((a: any) => a.action);
assert.equal(acts2[0], 'restored-backup');
console.log('ok  backup has no AI key; restore brings back receipts, history and settings, keeps this phone\'s key');
assert.throws(() => parseBackup('{"hello":1}'), /isn't a TillTrack backup/);
console.log('ok  wrong file is refused');
await purgeReceipt(db2, rows[0].id);
assert.equal((await allReceiptRows(db2)).length, 1);
console.log('ok  delete forever');
