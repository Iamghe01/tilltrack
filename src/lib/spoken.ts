// Turns a receipt read aloud into receipt-like rows, e.g.
//   "Carrefour. Milk 6.50. Chicken 2 at 14.50. Apples 0.65 kilo 6.50. Total 42"
// becomes
//   CARREFOUR / Milk    6.50 / Chicken 2 x 14.50    29.00 / Apples 0.650 kg @ 10.00    6.50 / TOTAL    42.00
// Those rows then go through the same reader as scans and pasted text.

const ONES: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** "twenty five" → 25, "one hundred twenty" → 120; returns null if the words aren't a number. */
function wordsToInt(words: string[]): number | null {
  let total = 0;
  let cur = 0;
  let any = false;
  for (const w of words) {
    if (w in ONES) cur += ONES[w];
    else if (w in TENS) cur += TENS[w];
    else if (w === 'hundred') cur = (cur || 1) * 100;
    else if (w === 'thousand') {
      total += (cur || 1) * 1000;
      cur = 0;
    } else if (w === 'and' && any) continue;
    else return null;
    any = true;
  }
  return any ? total + cur : null;
}

/** "six fifty" is two numbers (6, 50); "twenty one seventy five" is (21, 75); "one hundred twenty" is one. */
function splitNumberWords(words: string[]): string[][] {
  const groups: string[][] = [];
  let cur: string[] = [];
  for (const w of words) {
    const prev = cur[cur.length - 1];
    const prevIsOnes = prev != null && prev in ONES;
    const prevIsTens = prev != null && prev in TENS;
    const startsNew = (prevIsOnes && (w in TENS || w in ONES)) || (prevIsTens && w in TENS);
    if (startsNew) {
      groups.push(cur);
      cur = [];
    }
    if (w !== 'and' || cur.length) cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

const NUMWORD = new RegExp(`\\b(?:${[...Object.keys(ONES), ...Object.keys(TENS), 'hundred', 'thousand'].join('|')})(?:[\\s-]+(?:and\\s+)?(?:${[...Object.keys(ONES), ...Object.keys(TENS), 'hundred', 'thousand'].join('|')}))*\\b`, 'g');

export function normaliseSpeech(text: string): string {
  let s = ` ${text.toLowerCase()} `;
  s = s.replace(/(\d),(\d{3})\b/g, '$1$2'); // 1,250 → 1250
  // Number words → digits
  s = s.replace(NUMWORD, (m) => splitNumberWords(m.split(/[\s-]+/)).map((g) => wordsToInt(g) ?? g.join(' ')).join(' '));
  // "6 point 5" / "6 dirhams 50" / "6 and 50 fils" → 6.5 / 6.50
  s = s.replace(/(\d+)\s*(?:point|dot)\s*(\d+)/g, '$1.$2');
  s = s.replace(/(\d+)\s*(?:dirhams?|aed|dhs?)\s*(?:and\s*)?(\d{1,2})\s*(?:fils)?\b/g, (_, a, b) => `${a}.${b.padStart(2, '0')}`);
  s = s.replace(/\b(\d+)\s+fils\b/g, (_, b) => `0.${b.padStart(2, '0')}`);
  // "six fifty" said as two numbers → 6.50 (only when the second is 10–99)
  s = s.replace(/\b(\d{1,3}) (\d{2})\b(?!\s*(?:kg|kilo|x|times|pieces|pcs))/g, '$1.$2');
  s = s.replace(/\b(?:dirhams?|aed|dhs?)\b/g, ' ');
  s = s.replace(/\b(\d+(?:\.\d+)?)\s*(?:kilos?|kilograms?|kgs?)\b/g, '$1 kg');
  s = s.replace(/\b(\d+)\s*(?:grams?|gms?)\b/g, (_, g) => `${(Number(g) / 1000).toFixed(3)} kg`);
  return s.replace(/\s+/g, ' ').trim();
}

const NUM = '(\\d+(?:\\.\\d+)?)';
const money = (n: number) => n.toFixed(2);
const title = (s: string) => s.trim().replace(/\b\w/g, (c) => c.toUpperCase());

export function spokenToRows(transcript: string): string[] {
  const text = normaliseSpeech(transcript);
  // Split into spoken lines: full stops, commas, "next", "then", "new line" (but not decimal points).
  const parts = text
    .split(/(?<!\d)[.,;!?](?!\d)|[.,;!?](?=\s|$)|\bnext\b|\bthen\b|\bnew line\b|\bnew item\b/)
    .map((p) => p.trim())
    .filter(Boolean);

  const rows: string[] = [];
  for (const p of parts) {
    let m: RegExpMatchArray | null;
    if ((m = p.match(new RegExp(`^(?:the\\s+)?(?:grand\\s+)?total(?:\\s+is|\\s+was)?\\s+${NUM}$`)))) {
      rows.push(`TOTAL    ${money(Number(m[1]))}`);
    } else if ((m = p.match(new RegExp(`^(?:vat|tax)(?:\\s+is|\\s+was)?\\s+${NUM}$`)))) {
      rows.push(`VAT INCLUDED    ${money(Number(m[1]))}`);
    } else if ((m = p.match(new RegExp(`^(.*?)\\s+${NUM}\\s*kg\\s+(?:for\\s+|at\\s+)?${NUM}$`)))) {
      // "apples 0.65 kg 6.50" → weight and line total
      const w = Number(m[2]);
      const t = Number(m[3]);
      rows.push(`${title(m[1])} ${w.toFixed(3)} kg @ ${money(w ? t / w : t)}    ${money(t)}`);
    } else if ((m = p.match(new RegExp(`^(.*?)\\s+${NUM}\\s*(?:x|times|at|@|each at|for)\\s+${NUM}(?:\\s+each)?$`)))) {
      // "chicken 2 at 14.50" → 2 × 14.50
      const q = Number(m[2]);
      const each = Number(m[3]);
      rows.push(`${title(m[1])} ${q} x ${money(each)}    ${money(q * each)}`);
    } else if ((m = p.match(new RegExp(`^${NUM}\\s+(?:pieces?\\s+(?:of\\s+)?|packs?\\s+(?:of\\s+)?)?(.*?)\\s+${NUM}$`)))) {
      // "2 chicken 29" → 2 pieces, 29 in total
      const q = Number(m[1]);
      const t = Number(m[3]);
      rows.push(`${title(m[2])} ${q} x ${money(q ? t / q : t)}    ${money(t)}`);
    } else if ((m = p.match(new RegExp(`^(.*?[a-z].*?)\\s+${NUM}$`)))) {
      rows.push(`${title(m[1])}    ${money(Number(m[2]))}`);
    } else if (/[a-z]/.test(p) && !rows.length) {
      rows.push(p.toUpperCase()); // first words without a price: the store
    }
  }
  return rows;
}
