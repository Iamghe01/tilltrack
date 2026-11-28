// The full scan: photo → text on the phone → AI tidy-up → draft.
// Every path ends quickly (about 20 s at most) in a draft you can edit, or a
// clear error that still offers the text that was read.
import type { SQLiteDatabase } from 'expo-sqlite';
import { AiError, extractReceipt, hasAiKey, type ExtractionResult } from './ai';
import { knownItems, logScan, type DraftReceipt } from './db';
import { parseRowsLocally } from './localParse';
import { ocrAvailable, readPages } from './ocr';
import type { Settings } from './settings';

export type ScanStage = 'preparing' | 'reading' | 'ai' | 'photo-ai';

export interface ScanOutcome {
  draft: DraftReceipt;
  warnings: string[];
  info: string; // shown on the review screen, e.g. "Read on your phone in 1.4 s"
  /** When set, the AI is still checking in the background; the review screen shows its result when it arrives. */
  background?: Promise<BackgroundCheck>;
}

export type BackgroundCheck =
  | { ok: true; draft: DraftReceipt; warnings: string[]; info: string }
  | { ok: false; reason: string };

/** Thrown when nothing usable came out; carries any text the phone did read, so it can be edited by hand. */
export class ScanFailed extends AiError {
  constructor(message: string, hint: string | undefined, public rows: string[]) {
    super(message, hint);
  }
}

// ---------- scan report (to copy and share when a receipt reads badly) ----------

interface Report {
  started: number;
  steps: string[];
  rows: string[];
}
let report: Report = { started: Date.now(), steps: [], rows: [] };

function newReport() {
  report = { started: Date.now(), steps: [], rows: [] };
}

export function reportStep(text: string) {
  report.steps.push(`${((Date.now() - report.started) / 1000).toFixed(1)}s  ${text}`);
}

export function getScanReport(): string {
  return [
    'TillTrack scan report',
    `Time: ${new Date(report.started).toISOString()}`,
    `Phone text reader available: ${ocrAvailable ? 'yes' : 'no'}`,
    '',
    'Steps:',
    ...report.steps.map((s) => '  ' + s),
    '',
    `Text read on the phone (${report.rows.length} rows):`,
    ...report.rows.slice(0, 120),
  ].join('\n');
}

function label(r: ExtractionResult) {
  return r.via === 'Gemini' ? 'Gemini' : `${r.model ?? 'AI'} via FreeLLMAPI`;
}

export async function runScan(
  db: SQLiteDatabase,
  settings: Settings,
  image: { uri: string; base64: string; pages?: string[] },
  onStage: (s: ScanStage) => void,
  signal?: AbortSignal,
  /** Called as soon as the phone has read the text, so the screen can offer "Show what was read". */
  onLocal?: (rows: string[], local: ReturnType<typeof parseRowsLocally> | null) => void,
): Promise<ScanOutcome> {
  newReport();
  const t0 = Date.now();
  // The whole scan must finish within about 22 seconds; the AI only gets what's left.
  const deadline = t0 + 22000;
  const left = (min: number) => Math.max(min, deadline - Date.now());
  const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
  const known = await knownItems(db);
  const history = new Map(known.map((k) => [k.item_key, k.category]));
  const knownNames = known.slice(0, 80).map((k) => k.name);
  const key = hasAiKey(settings);
  reportStep(`mode=${settings.scanMode} provider=${settings.provider} key=${key ? 'yes' : 'no'} pages=${image.pages?.length ?? 1}`);

  const log = (mode: string, ok: boolean, items: number, message: string | null = null) =>
    logScan(db, { mode, ms: Date.now() - t0, ok, items, message }).catch(() => {});

  // 1. Read the text on the phone (about a second, works offline).
  let rows: string[] = [];
  if (settings.scanMode !== 'photo' && ocrAvailable) {
    onStage('reading');
    try {
      rows = await readPages(image.pages?.length ? image.pages : [image.uri]);
      reportStep(`phone read ${rows.length} rows`);
    } catch (e) {
      reportStep(`phone reader failed: ${(e as Error).message}`);
      rows = [];
    }
  }
  report.rows = rows;
  const local = rows.length >= 2 ? parseRowsLocally(rows, settings.currency, history) : null;
  if (local) reportStep(`phone found ${local.draft.items.length} items, total ${local.draft.total}`);
  onLocal?.(rows, local);

  const phoneResult = (extra: string[] = []): ScanOutcome => ({
    draft: local!.draft,
    warnings: [...extra, ...local!.warnings],
    info: `Read on your phone in ${secs()} s`,
  });

  // 2a. Phone only (offline mode or no key).
  if (local?.draft.items.length && (settings.scanMode === 'offline' || !key)) {
    await log('offline', true, local.draft.items.length);
    return phoneResult();
  }

  // 2b. The phone found items: open them now, and let the AI check in the background.
  if (local?.draft.items.length && key && settings.scanMode !== 'photo') {
    const phoneSecs = secs();
    const background: Promise<BackgroundCheck> = extractReceipt(settings, { kind: 'text', rows, knownNames }, { timeoutMs: 30000, attempts: 2 })
      .then(async (ai) => {
        await log('text+ai', true, ai.draft.items.length);
        return { ok: true as const, draft: ai.draft, warnings: ai.warnings, info: `Checked by ${label(ai)} in ${secs()} s` };
      })
      .catch(async (e) => {
        const why = e instanceof AiError ? e.message : String(e);
        await log('offline-fallback', true, local.draft.items.length, why);
        return { ok: false as const, reason: why };
      });
    return {
      draft: local.draft,
      warnings: local.warnings.filter((w) => !w.startsWith('Read offline')),
      info: `Read on your phone in ${phoneSecs} s`,
      background,
    };
  }

  // 2c. Text but no items found: ask the AI to arrange the text (short wait, one try).
  if (rows.length >= 2 && key && settings.scanMode !== 'photo') {
    onStage('ai');
    try {
      const ai = await extractReceipt(settings, { kind: 'text', rows, knownNames }, { timeoutMs: Math.min(12000, left(6000)), attempts: 1, signal });
      reportStep(`AI arranged the text: ${ai.draft.items.length} items`);
      if (ai.draft.items.length) {
        await log('text+ai', true, ai.draft.items.length);
        return { draft: ai.draft, warnings: ai.warnings, info: `Read on your phone, arranged by ${label(ai)} in ${secs()} s` };
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      reportStep(`AI on text failed: ${(e as Error).message}`);
    }
  }

  // 3. Last try: the AI looks at the photo itself (one try, 25 s at most).
  if (key && !signal?.aborted) {
    onStage('photo-ai');
    try {
      const ai = await extractReceipt(settings, { kind: 'image', base64: image.base64 }, { timeoutMs: left(8000), attempts: 1, signal });
      reportStep(`AI read the photo: ${ai.draft.items.length} items`);
      await log('photo+ai', true, ai.draft.items.length);
      return { draft: ai.draft, warnings: ai.warnings, info: `Read from the photo by ${label(ai)} in ${secs()} s` };
    } catch (e) {
      if (signal?.aborted) throw e;
      reportStep(`AI on photo failed: ${(e as Error).message}`);
      await log('photo+ai', false, 0, (e as Error).message);
    }
  } else {
    await log('none', false, 0, rows.length ? 'text found but no items, no key' : 'no text found');
  }

  throw new ScanFailed(
    rows.length ? "Couldn't find the items on this receipt." : "Couldn't read any text in that photo.",
    rows.length
      ? 'You can fix the text it read and arrange it, or use Paste with your AI app.'
      : 'Try again in better light with the receipt flat, or use Paste with Google Lens or your AI app.',
    rows,
  );
}

/** Pasted or spoken text: arrange it on the phone, let the AI check it in the background. */
export async function runTextImport(db: SQLiteDatabase, settings: Settings, rows: string[], method: 'paste' | 'voice' = 'paste'): Promise<ScanOutcome> {
  const t0 = Date.now();
  const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
  const known = await knownItems(db);
  const history = new Map(known.map((k) => [k.item_key, k.category]));
  const knownNames = known.slice(0, 80).map((k) => k.name);
  const local = parseRowsLocally(rows, settings.currency, history);
  const base: DraftReceipt = { ...local.draft, source: 'scan', method };
  const what = method === 'voice' ? 'what you said' : 'the pasted text';

  if (hasAiKey(settings) && settings.scanMode !== 'offline') {
    const background: Promise<BackgroundCheck> = extractReceipt(settings, { kind: 'text', rows, knownNames }, { timeoutMs: 30000, attempts: 2 })
      .then(async (ai) => {
        await logScan(db, { mode: `${method}+ai`, ms: Date.now() - t0, ok: true, items: ai.draft.items.length }).catch(() => {});
        return { ok: true as const, draft: { ...ai.draft, method }, warnings: ai.warnings, info: `Arranged by ${label(ai)} in ${secs()} s` };
      })
      .catch(async (e) => {
        const why = e instanceof AiError ? e.message : String(e);
        await logScan(db, { mode: method, ms: Date.now() - t0, ok: local.draft.items.length > 0, items: local.draft.items.length, message: why }).catch(() => {});
        return { ok: false as const, reason: why };
      });
    return { draft: base, warnings: local.warnings.filter((w) => !w.startsWith('Read offline')), info: `Arranged from ${what}`, background };
  }
  await logScan(db, { mode: method, ms: Date.now() - t0, ok: local.draft.items.length > 0, items: local.draft.items.length }).catch(() => {});
  return { draft: base, warnings: local.warnings.map((w) => w.replace('Read offline from the photo', `Arranged from ${what}`)), info: `Arranged from ${what}` };
}
