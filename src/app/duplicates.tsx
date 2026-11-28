import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Button, Card, Empty, Ionicons, Screen, styles } from '../components/ui';
import { allReceiptsWithItems, deleteReceipt, ignoredPairs, ignorePair, type Receipt, type ReceiptItem } from '../lib/db';
import { findAllDuplicates } from '../lib/duplicates';
import { money, prettyDate } from '../lib/format';
import { theme } from '../lib/theme';

type R = Receipt & { items: ReceiptItem[] };

export default function Duplicates() {
  const db = useSQLiteContext();
  const [pairs, setPairs] = useState<{ a: R; b: R; score: number; reasons: string[] }[] | null>(null);

  const load = useCallback(() => {
    (async () => {
      const [rs, ignored] = await Promise.all([allReceiptsWithItems(db), ignoredPairs(db)]);
      setPairs(findAllDuplicates(rs, ignored));
    })();
  }, [db]);
  useFocusEffect(load);

  async function remove(r: R) {
    await deleteReceipt(db, r.id);
    load();
  }
  async function keepBoth(a: R, b: R) {
    await ignorePair(db, a.id, b.id);
    load();
  }

  const side = (r: R, other: R) => (
    <Pressable
      onPress={() => router.push({ pathname: '/receipt/[id]', params: { id: String(r.id) } })}
      style={{ flex: 1, backgroundColor: theme.cardAlt, borderRadius: 12, padding: 10 }}
    >
      <Text style={[styles.body, { fontWeight: '800' }]} numberOfLines={1}>{r.store || 'Unknown store'}</Text>
      <Text style={styles.hint}>{prettyDate(r.date)}{r.time ? ` · ${r.time}` : ''}</Text>
      <Text style={{ fontSize: 17, fontWeight: '800', color: theme.ink, marginTop: 4 }}>{money(r.total, '')}</Text>
      <Text style={styles.hint}>
        {r.items.length} items · added {r.created_at.slice(0, 10)}
        {r.id > other.id ? ' (newer)' : ' (older)'}
      </Text>
      <Text style={[styles.hint, { color: theme.accent, fontWeight: '700' }]}>Open ›</Text>
    </Pressable>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Find duplicates' }} />
      <Screen padTop={false}>
        {pairs == null ? (
          <ActivityIndicator color={theme.accent} style={{ marginTop: 40 }} />
        ) : pairs.length === 0 ? (
          <Empty icon="checkmark-done-circle-outline" title="No duplicates found" text="None of your saved receipts look like the same receipt saved twice." />
        ) : (
          <>
            <Text style={[styles.sub, { marginBottom: 10 }]}>
              {pairs.length} {pairs.length === 1 ? 'pair looks' : 'pairs look'} like the same receipt saved twice. Deleted ones go to Recently deleted for 30 days.
            </Text>
            {pairs.map(({ a, b, score, reasons }) => (
              <Card key={`${a.id}-${b.id}`}>
                <View style={[styles.row, { gap: 6, marginBottom: 8 }]}>
                  <Ionicons name={score >= 0.95 ? 'alert-circle' : 'help-circle-outline'} size={18} color={score >= 0.95 ? theme.accent : theme.warn} />
                  <Text style={[styles.body, { fontWeight: '700', flex: 1 }]}>{score >= 0.95 ? 'Almost certainly the same' : 'Probably the same'}</Text>
                </View>
                <Text style={[styles.hint, { marginTop: 0, marginBottom: 8 }]}>{reasons.join(' · ')}</Text>
                <View style={[styles.row, { gap: 8, alignItems: 'stretch' }]}>
                  {side(a, b)}
                  {side(b, a)}
                </View>
                <View style={[styles.row, { gap: 8, marginTop: 10 }]}>
                  <Button title="Delete newer" icon="trash-outline" kind="danger" onPress={() => remove(a.id > b.id ? a : b)} style={{ flex: 1, paddingVertical: 10 }} />
                  <Button title="Keep both" kind="secondary" onPress={() => keepBoth(a, b)} style={{ flex: 1, paddingVertical: 10 }} />
                </View>
              </Card>
            ))}
          </>
        )}
      </Screen>
    </>
  );
}
