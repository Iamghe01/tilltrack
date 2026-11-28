import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { router, Stack } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { Button, Card, Ionicons, Screen, SectionTitle, styles } from '../components/ui';
import { setPendingDraft } from '../lib/draft';
import { runTextImport } from '../lib/scanPipeline';
import { loadSettings } from '../lib/settings';
import { spokenToRows } from '../lib/spoken';
import { theme } from '../lib/theme';

export default function Voice() {
  const db = useSQLiteContext();
  const [listening, setListening] = useState(false);
  const [text, setText] = useState(''); // everything confirmed so far (you can edit it)
  const [partial, setPartial] = useState(''); // what's being heard right now
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState(true);
  const textRef = useRef('');
  textRef.current = text;

  useEffect(() => {
    try {
      setAvailable(ExpoSpeechRecognitionModule.isRecognitionAvailable());
    } catch {
      setAvailable(false);
    }
    return () => {
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        /* not running */
      }
    };
  }, []);

  useSpeechRecognitionEvent('start', () => setListening(true));
  useSpeechRecognitionEvent('end', () => {
    setListening(false);
    setPartial('');
  });
  useSpeechRecognitionEvent('result', (e) => {
    const said = e.results[0]?.transcript ?? '';
    if (e.isFinal) {
      // Each finished phrase becomes its own line.
      setText((t) => (t ? `${t.trimEnd()}\n${said.trim()}` : said.trim()));
      setPartial('');
    } else setPartial(said);
  });
  useSpeechRecognitionEvent('error', (e) => {
    setListening(false);
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    Alert.alert("Couldn't listen", `${e.message || e.error}. You can also tap the mic on your keyboard and dictate into the box.`);
  });

  async function toggle() {
    if (listening) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Microphone needed', 'Allow the microphone in Android settings to read receipts aloud.');
      return;
    }
    ExpoSpeechRecognitionModule.start({
      lang: 'en-US',
      interimResults: true,
      continuous: true,
      addsPunctuation: true,
      androidIntentOptions: { EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 4000 },
    });
  }

  async function arrange() {
    if (listening) ExpoSpeechRecognitionModule.stop();
    const all = [textRef.current, partial].filter(Boolean).join('\n');
    // Each spoken line can hold several items; split them into receipt rows.
    const rows = all.split('\n').flatMap((line) => spokenToRows(line));
    if (!rows.length) return Alert.alert('Nothing to arrange', 'Read a few items with their prices first, e.g. "Milk 6.50".');
    setBusy(true);
    try {
      const settings = await loadSettings(db);
      const res = await runTextImport(db, settings, rows, 'voice');
      setPendingDraft(res.draft, res.warnings, res.info, res.background);
      router.replace({ pathname: '/receipt/[id]', params: { id: 'new' } });
    } finally {
      setBusy(false);
    }
  }

  const preview = [text, partial].filter(Boolean).join('\n');
  const rows = preview ? preview.split('\n').flatMap((l) => spokenToRows(l)) : [];

  return (
    <>
      <Stack.Screen options={{ title: 'Read a receipt aloud' }} />
      <Screen padTop={false}>
        <Card style={{ alignItems: 'center', paddingVertical: 22 }}>
          <Pressable
            onPress={toggle}
            disabled={!available}
            style={({ pressed }) => ({
              width: 96,
              height: 96,
              borderRadius: 48,
              backgroundColor: listening ? theme.accent : theme.accentSoft,
              alignItems: 'center',
              justifyContent: 'center',
              transform: [{ scale: pressed ? 0.95 : 1 }],
            })}
          >
            <Ionicons name={listening ? 'stop' : 'mic'} size={44} color={listening ? '#fff' : theme.accent} />
          </Pressable>
          <Text style={[styles.body, { fontWeight: '800', marginTop: 12, fontSize: 17 }]}>
            {!available ? 'Voice input isn’t available on this phone' : listening ? 'Listening… tap to stop' : 'Tap and read the receipt'}
          </Text>
          <Text style={[styles.hint, { textAlign: 'center' }]}>
            {available ? 'Pause between items. Say "next" to start a new item.' : 'Tap the box below and use the mic on your keyboard instead.'}
          </Text>
        </Card>

        <SectionTitle>What you said</SectionTitle>
        <Card>
          <TextInput
            value={listening && partial ? `${text}${text ? '\n' : ''}${partial}` : text}
            onChangeText={setText}
            editable={!listening}
            multiline
            textAlignVertical="top"
            placeholder={'e.g.\nCarrefour\nMilk 6.50\nChicken 2 at 14.50\nApples 0.65 kilo 6.50\nTotal 42'}
            placeholderTextColor={theme.inkFaint}
            style={[styles.input, { minHeight: 130, fontSize: 16 }]}
          />
          {rows.length ? (
            <View style={{ marginTop: 10 }}>
              <Text style={[styles.hint, { marginTop: 0, marginBottom: 4 }]}>Will be read as:</Text>
              {rows.slice(0, 12).map((r, i) => (
                <Text key={i} style={{ fontFamily: 'monospace', fontSize: 13, color: theme.inkSoft }} numberOfLines={1}>
                  {r}
                </Text>
              ))}
            </View>
          ) : null}
          <View style={[styles.row, { gap: 8, marginTop: 12 }]}>
            <Button title="Clear" kind="secondary" onPress={() => { setText(''); setPartial(''); }} style={{ flex: 1 }} />
            <Button title="Arrange it" icon="sparkles" onPress={arrange} loading={busy} disabled={!preview.trim()} style={{ flex: 2 }} />
          </View>
        </Card>

        <SectionTitle>How to say it</SectionTitle>
        <Card>
          {[
            ['storefront-outline', 'Start with the store: "Lulu".'],
            ['pricetag-outline', 'Name, then price: "Milk six fifty" or "Milk 6.50".'],
            ['layers-outline', 'Several of one: "Chicken 2 at 14.50".'],
            ['scale-outline', 'Weighed: "Apples 0.65 kilo 6.50" (weight, then what you paid).'],
            ['receipt-outline', 'End with: "Total 42".'],
          ].map(([icon, t]) => (
            <View key={t} style={[styles.row, { gap: 10, marginBottom: 8 }]}>
              <Ionicons name={icon as 'mic'} size={18} color={theme.accent} />
              <Text style={[styles.body, { flex: 1 }]}>{t}</Text>
            </View>
          ))}
        </Card>
        <View style={{ height: 40 }} />
      </Screen>
    </>
  );
}
