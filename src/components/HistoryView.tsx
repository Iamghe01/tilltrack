// Receipts → History: everything added, edited or deleted, newest first,
// plus Recently deleted with Restore.
import { File } from 'expo-file-system';
import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { listActivity, listDeleted, purgeReceipt, restoreReceipt, type ActivityEntry, type Receipt } from '../lib/db';
import { money, prettyDate } from '../lib/format';
import { theme } from '../lib/theme';
import { Button, Card, Ionicons, SectionTitle, styles, type IconName } from './ui';

const ACTIONS: Record<string, { icon: IconName; label: string; color: string }> = {
  scanned: { icon: 'scan', label: 'Scanned', color: theme.accent },
  pasted: { icon: 'clipboard-outline', label: 'Pasted', color: '#3F7CAC' },
  imported: { icon: 'sparkles', label: 'Imported from AI app', color: '#7A6FAE' },
  voice: { icon: 'mic-outline', label: 'Added by voice', color: '#2E9C8A' },
  typed: { icon: 'create-outline', label: 'Typed in', color: theme.inkSoft },
  edited: { icon: 'pencil', label: 'Edited', color: theme.warn },
  deleted: { icon: 'trash-outline', label: 'Deleted', color: theme.accent },
  replaced: { icon: 'swap-horizontal', label: 'Replaced by a new scan', color: theme.warn },
  restored: { icon: 'arrow-undo', label: 'Restored', color: theme.good },
  'restored-backup': { icon: 'cloud-download-outline', label: 'Restored from backup', color: theme.good },
};

/** SQLite stores UTC "YYYY-MM-DD HH:MM:SS"; show it in local time. */
function localTime(utc: string) {
  const d = new Date(utc.replace(' ', 'T') + 'Z');
  return { day: d.toDateString(), time: d.toTimeString().slice(0, 5), date: d };
}

export function HistoryView({ currency }: { currency: string }) {
  const db = useSQLiteContext();
  const [entries, setEntries] = useState<(ActivityEntry & { deleted_at: string | null; exists_: number })[]>([]);
  const [deleted, setDeleted] = useState<(Receipt & { item_count: number })[]>([]);
  const [showDeleted, setShowDeleted] = useState(false);

  const load = useCallback(() => {
    listActivity(db).then(setEntries);
    listDeleted(db).then(setDeleted);
  }, [db]);
  useFocusEffect(load);

  const groups = useMemo(() => {
    const map = new Map<string, { label: string; rows: typeof entries }>();
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86400000).toDateString();
    for (const e of entries) {
      const t = localTime(e.at);
      const label = t.day === today ? 'Today' : t.day === yesterday ? 'Yesterday' : t.date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
      const g = map.get(t.day) ?? { label, rows: [] };
      g.rows.push(e);
      map.set(t.day, g);
    }
    return [...map.values()];
  }, [entries]);

  async function restore(r: Receipt) {
    await restoreReceipt(db, r.id);
    load();
  }

  function forget(r: Receipt) {
    Alert.alert('Delete forever?', "This can't be undone.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete forever',
        style: 'destructive',
        onPress: async () => {
          const photo = await purgeReceipt(db, r.id);
          if (photo) {
            try {
              new File(photo).delete();
            } catch {
              /* already gone */
            }
          }
          load();
        },
      },
    ]);
  }

  return (
    <View>
      {deleted.length ? (
        <Card onPress={() => setShowDeleted((v) => !v)} style={{ backgroundColor: theme.cardAlt }}>
          <View style={[styles.row, { gap: 10 }]}>
            <Ionicons name="trash-bin-outline" size={20} color={theme.inkSoft} />
            <Text style={[styles.body, { flex: 1, fontWeight: '700' }]}>Recently deleted ({deleted.length})</Text>
            <Ionicons name={showDeleted ? 'chevron-up' : 'chevron-down'} size={18} color={theme.inkSoft} />
          </View>
          <Text style={styles.hint}>Kept for 30 days. Tap Restore to bring a receipt back.</Text>
          {showDeleted
            ? deleted.map((r) => (
                <View key={r.id} style={{ borderTopWidth: 1, borderTopColor: theme.border, marginTop: 10, paddingTop: 10 }}>
                  <View style={[styles.row, { justifyContent: 'space-between' }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.body, { fontWeight: '700' }]} numberOfLines={1}>{r.store || 'Unknown store'}</Text>
                      <Text style={styles.hint}>
                        {prettyDate(r.date)} · {r.item_count} items · deleted {localTime(r.deleted_at ?? '').date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                      </Text>
                    </View>
                    <Text style={[styles.body, { fontWeight: '800' }]}>{money(r.total, currency)}</Text>
                  </View>
                  <View style={[styles.row, { gap: 8, marginTop: 6 }]}>
                    <Button title="Restore" icon="arrow-undo" kind="secondary" onPress={() => restore(r)} style={{ flex: 1, paddingVertical: 9 }} />
                    <Button title="Delete forever" kind="ghost" onPress={() => forget(r)} />
                  </View>
                </View>
              ))
            : null}
        </Card>
      ) : null}

      {groups.length === 0 ? (
        <Text style={[styles.muted, { textAlign: 'center', marginTop: 24 }]}>Nothing yet. Every receipt you scan, paste, type, edit or delete will be listed here.</Text>
      ) : null}

      {groups.map((g) => (
        <View key={g.label}>
          <SectionTitle>{g.label}</SectionTitle>
          <Card style={{ paddingVertical: 2 }}>
            {g.rows.map((e, i) => {
              const a = ACTIONS[e.action] ?? { icon: 'ellipse-outline' as IconName, label: e.action, color: theme.inkSoft };
              const canOpen = e.receipt_id != null && e.exists_ === 1 && !e.deleted_at;
              return (
                <Pressable
                  key={e.id}
                  disabled={!canOpen}
                  onPress={() => router.push({ pathname: '/receipt/[id]', params: { id: String(e.receipt_id) } })}
                  style={({ pressed }) => [
                    styles.row,
                    { gap: 12, paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderTopColor: theme.border, opacity: pressed ? 0.7 : 1 },
                  ]}
                >
                  <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: `${a.color}22`, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name={a.icon} size={17} color={a.color} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.body, { fontWeight: '700' }]} numberOfLines={1}>
                      {a.label}
                      {e.store ? <Text style={{ fontWeight: '400' }}> · {e.store}</Text> : null}
                    </Text>
                    <Text style={styles.hint} numberOfLines={1}>
                      {localTime(e.at).time}
                      {e.items != null ? ` · ${e.items} items` : ''}
                      {e.detail ? ` · ${e.detail}` : ''}
                      {e.deleted_at && e.action !== 'deleted' && e.action !== 'replaced' ? ' · now deleted' : ''}
                    </Text>
                  </View>
                  {e.total != null ? <Text style={[styles.body, { fontWeight: '700' }]}>{money(e.total, '')}</Text> : null}
                  {canOpen ? <Ionicons name="chevron-forward" size={16} color={theme.inkFaint} /> : null}
                </Pressable>
              );
            })}
          </Card>
        </View>
      ))}
    </View>
  );
}
