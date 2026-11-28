// Saving backups to files and folders on the phone.
import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import { backupFileName, buildBackup, type BackupFile } from './backupCore';
import { loadSettings, saveSettings } from './settings';
import { toISODate } from './stats';

export { buildBackup, parseBackup, restoreBackup, backupFileName, type BackupFile } from './backupCore';

/** Writes a backup to the app's cache, ready to share or save. */
export async function writeBackupToCache(db: SQLiteDatabase): Promise<{ file: File; backup: BackupFile }> {
  const backup = await buildBackup(db);
  const file = new File(Paths.cache, backupFileName());
  file.create({ overwrite: true });
  await file.write(JSON.stringify(backup));
  return { file, backup };
}

// ---------- daily auto-backup to a folder you chose ----------

/** Asks you to pick a folder (e.g. in Google Drive or Downloads). Returns its address, or '' if cancelled. */
export async function chooseBackupFolder(): Promise<string> {
  try {
    const dir = await Directory.pickDirectoryAsync();
    return dir?.uri ?? '';
  } catch {
    return '';
  }
}

export async function backupToFolder(db: SQLiteDatabase, folderUri: string, keep = 7) {
  const dir = new Directory(folderUri);
  const backup = await buildBackup(db);
  const name = backupFileName();
  // Replace today's file if it's already there.
  for (const entry of dir.list()) {
    if (entry instanceof File && entry.name === name) entry.delete();
  }
  const file = dir.createFile(name, 'application/json');
  await file.write(JSON.stringify(backup));
  // Keep only the newest few backups.
  const old = dir
    .list()
    .filter((e): e is File => e instanceof File && /^TillTrack-backup-\d{4}-\d{2}-\d{2}\.json$/.test(e.name))
    .sort((a, b) => (a.name < b.name ? 1 : -1))
    .slice(keep);
  for (const f of old) {
    try {
      f.delete();
    } catch {
      /* ignore */
    }
  }
  return backup;
}

/** Runs at most once a day, when the app opens. Never throws. */
export async function autoBackupIfDue(db: SQLiteDatabase): Promise<'done' | 'skipped' | 'failed'> {
  try {
    const s = await loadSettings(db);
    const today = toISODate(new Date());
    if (!s.backupFolder || s.lastAutoBackup === today) return 'skipped';
    const n = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM receipts');
    if (!n?.n) return 'skipped';
    await backupToFolder(db, s.backupFolder);
    await saveSettings(db, { ...s, lastAutoBackup: today });
    return 'done';
  } catch {
    return 'failed';
  }
}
