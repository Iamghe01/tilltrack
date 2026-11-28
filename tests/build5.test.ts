// Build 5: voice entry, duplicates, receipt numbers.
import assert from 'node:assert/strict';
import { bestDuplicate, dupScore, findAllDuplicates } from '../src/lib/duplicates';
import { findReceiptNo, parseRowsLocally } from '../src/lib/localParse';
import { normaliseSpeech, spokenToRows } from '../src/lib/spoken';

let passed = 0;
const test = (n: string, fn: () => void) => { fn(); passed++; console.log('  ok  ', n); };

test('spoken numbers become digits', () => {
  assert.equal(normaliseSpeech('milk six fifty'), 'milk 6.50');
  assert.equal(normaliseSpeech('bread three point five dirhams'), 'bread 3.5');
  assert.equal(normaliseSpeech('rice forty two dirhams fifty fils'), 'rice 42.50');
  assert.equal(normaliseSpeech('apples 650 grams'), 'apples 0.650 kg');
});

test('a read-aloud receipt becomes items, weights, quantities and a total', () => {
  const rows = spokenToRows('Carrefour. Milk 6.50. Chicken 2 at 14.50. Apples 0.65 kilo 6.50. Total 42');
  assert.deepEqual(rows, [
    'CARREFOUR',
    'Milk    6.50',
    'Chicken 2 x 14.50    29.00',
    'Apples 0.650 kg @ 10.00    6.50',
    'TOTAL    42.00',
  ]);
  const { draft } = parseRowsLocally(rows, 'AED', new Map(), '2026-11-28');
  assert.equal(draft.store, 'Carrefour');
  assert.deepEqual(draft.items.map((i) => [i.name, i.quantity, i.unit, i.total_price]), [
    ['Milk', 1, null, 6.5],
    ['Chicken', 2, null, 29],
    ['Apples', 0.65, 'kg', 6.5],
  ]);
  assert.equal(draft.total, 42);
});

test('"next" and "then" also split lines; words for numbers work', () => {
  const rows = spokenToRows('lulu next eggs twenty one seventy five next two water nineteen then total forty one seventy five');
  assert.deepEqual(rows, ['LULU', 'Eggs    21.75', 'Water 2 x 9.50    19.00', 'TOTAL    41.75']);
});

test('receipt numbers are found on the receipt', () => {
  assert.equal(findReceiptNo(['TAX INVOICE', 'Invoice No: INV-20391', 'MILK 6.50']), 'INV-20391');
  assert.equal(findReceiptNo(['Receipt # 000123']), '000123');
  assert.equal(findReceiptNo(['Thank you']), null);
});

const A = { id: 1, store: 'Carrefour MOE', date: '2026-11-20', total: 70.01, receipt_no: null, items: [{ name: 'Milk', total_price: 13 }, { name: 'Bread', total_price: 3.5 }] };

test('same receipt number = certain duplicate', () => {
  const r = dupScore({ ...A, receipt_no: 'INV1' }, { ...A, id: 2, date: '2026-11-25', receipt_no: 'inv1' });
  assert.equal(r.score, 1);
});
test('same store, day and total = very likely', () => {
  assert.equal(dupScore(A, { ...A, id: 2, store: 'Carrefour' }).score, 0.95);
});
test('store misread but same total and items = likely', () => {
  const r = dupScore(A, { ...A, id: 2, store: 'Carref0ur' });
  assert.equal(r.score, 0.9);
});
test('a day apart counts only when the printed time matches (misread date)', () => {
  assert.equal(dupScore({ ...A, time: '18:42' }, { ...A, id: 2, date: '2026-11-21', time: '18:42' }).score, 0.9);
  assert.equal(dupScore({ ...A, time: '18:42' }, { ...A, id: 2, date: '2026-11-21', time: '20:10' }).score, 0);
});
test('different shopping on the same day is not a duplicate', () => {
  const r = dupScore(A, { ...A, id: 2, total: 33.2, items: [{ name: 'Rice', total_price: 33.2 }] });
  assert.ok(r.score < 0.7);
});
test('bestDuplicate picks the strongest match; findAll lists pairs and skips ignored ones', () => {
  const saved = [{ ...A, id: 5, store: 'Lulu', total: 12, items: [] }, { ...A, id: 6 }];
  assert.equal(bestDuplicate(A, saved)?.receipt.id, 6);
  const all = [A, { ...A, id: 2 }, { ...A, id: 3, date: '2026-11-25' }];
  assert.equal(findAllDuplicates(all).length, 1);
  assert.equal(findAllDuplicates(all, new Set(['1-2'])).length, 0);
});

console.log(`\n${passed} build-5 tests passed`);
