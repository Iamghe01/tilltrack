// Spots a receipt that was probably saved already.
// A match on the printed receipt number is certain; otherwise the store,
// date, total and items are compared and a score from 0 to 1 is given.
import { normalizeKey } from './stats';

export interface DupReceipt {
  id?: number;
  store: string | null;
  date: string;
  total: number;
  receipt_no?: string | null;
  time?: string | null;
  items: { name: string; total_price: number }[];
}

export interface DupMatch<T> {
  receipt: T;
  score: number;
  reasons: string[];
}

function storeKey(s: string | null) {
  return normalizeKey(s ?? '').split(' ')[0] ?? '';
}

function dayGap(a: string, b: string) {
  return Math.abs((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86400000);
}

/** Share of lines that appear in both receipts with (almost) the same price. */
export function itemOverlap(a: DupReceipt['items'], b: DupReceipt['items']): number {
  if (!a.length || !b.length) return 0;
  const pool = b.map((x) => ({ k: normalizeKey(x.name), p: x.total_price, used: false }));
  let hits = 0;
  for (const x of a) {
    const k = normalizeKey(x.name);
    const m = pool.find((y) => !y.used && Math.abs(y.p - x.total_price) <= 0.05 && (y.k === k || y.k.includes(k) || k.includes(y.k)));
    if (m) {
      m.used = true;
      hits++;
    }
  }
  return hits / Math.max(a.length, b.length);
}

export function dupScore(a: DupReceipt, b: DupReceipt): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  if (a.receipt_no && b.receipt_no && a.receipt_no.toLowerCase() === b.receipt_no.toLowerCase()) {
    return { score: 1, reasons: [`same receipt number (${a.receipt_no})`] };
  }
  const gap = dayGap(a.date, b.date);
  if (gap > 1) return { score: 0, reasons };
  const sameTotal = Math.abs(a.total - b.total) <= Math.max(0.05, a.total * 0.005);
  const sameStore = !!storeKey(a.store) && storeKey(a.store) === storeKey(b.store);
  const overlap = itemOverlap(a.items, b.items);

  // A day apart only counts when the printed time is the same too (the date was misread);
  // otherwise it's more likely the same shopping on two different days.
  if (gap >= 1 && !(a.time && b.time && a.time === b.time)) {
    return { score: 0, reasons };
  }

  let score = 0;
  if (sameTotal) reasons.push('same total');
  if (sameStore) reasons.push('same store');
  if (gap === 0) reasons.push('same day');
  else reasons.push('one day apart');
  if (overlap >= 0.5) reasons.push(`${Math.round(overlap * 100)}% same items`);

  if (sameTotal && sameStore && gap === 0) score = 0.95;
  else if (sameTotal && overlap >= 0.6) score = 0.9;
  else if (sameTotal && sameStore) score = 0.8;
  else if (overlap >= 0.8) score = 0.75;
  else if (sameTotal && gap === 0 && a.total >= 20) score = 0.6;
  return { score, reasons };
}

/** Best likely match among saved receipts (score ≥ 0.7), or null. */
export function bestDuplicate<T extends DupReceipt>(draft: DupReceipt, saved: T[]): DupMatch<T> | null {
  let best: DupMatch<T> | null = null;
  for (const r of saved) {
    const { score, reasons } = dupScore(draft, r);
    if (score >= 0.7 && (!best || score > best.score)) best = { receipt: r, score, reasons };
  }
  return best;
}

/** All likely duplicate pairs among saved receipts, most certain first. */
export function findAllDuplicates<T extends DupReceipt & { id: number }>(rs: T[], ignored: Set<string> = new Set()) {
  const sorted = [...rs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  const out: { a: T; b: T; score: number; reasons: string[] }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (dayGap(sorted[i].date, sorted[j].date) > 1) break;
      const key = `${Math.min(sorted[i].id, sorted[j].id)}-${Math.max(sorted[i].id, sorted[j].id)}`;
      if (ignored.has(key)) continue;
      const { score, reasons } = dupScore(sorted[i], sorted[j]);
      if (score >= 0.7) out.push({ a: sorted[i], b: sorted[j], score, reasons });
    }
  }
  return out.sort((x, y) => y.score - x.score);
}
