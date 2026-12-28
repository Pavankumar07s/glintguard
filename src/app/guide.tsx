import { router } from 'expo-router';
import { Linking, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Divider, IconButton, PrimaryButton, TextButton, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

// 112 and 181: National Commission for Women, https://www.ncw.gov.in/other-useful-helplines/, read on 29 December 2026
const STEPS: [string, string][] = [
  ['Leave the private area', 'Move to a common area or step outside. Your safety comes first.'],
  ['Don’t take it apart', 'Opening or moving the object can destroy evidence. Photograph it from a distance instead.'],
  ['Report it to the host or platform', 'Tell the hotel, PG owner or booking platform and ask for another room.'],
  ['Contact the police if needed', 'Voyeurism is a crime in India (BNS §77). Dial 112, or 181 for the women’s helpline.'],
];

export default function Guide() {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar left={<IconButton icon="back" label="Back" onPress={() => router.back()} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 24 }}>
        <Txt v="title" style={{ marginTop: 12, marginBottom: 20 }}>If a spot still looks suspicious</Txt>
        {STEPS.map(([t, b], i) => (
          <View key={t}>
            <View style={{ flexDirection: 'row', paddingVertical: 14 }}>
              <Txt v="mono" style={{ width: 32, color: C.focus }}>{String(i + 1).padStart(2, '0')}</Txt>
              <View style={{ flex: 1 }}>
                <Txt v="bodyStrong">{t}</Txt>
                <Txt v="caption" style={{ marginTop: 4 }}>{b}</Txt>
              </View>
            </View>
            <Divider />
          </View>
        ))}
        <PrimaryButton label="Call 112" onPress={() => Linking.openURL('tel:112')} style={{ marginTop: 24 }} />
        <TextButton label="Women’s helpline 181" icon="phone" onPress={() => Linking.openURL('tel:181')} style={{ alignSelf: 'center', marginTop: 8 }} />
        <Txt v="caption" style={{ marginTop: 24 }}>
          GlintGuard ranks spots worth checking. It never says a room is safe: a lens facing away, or hidden behind a two-way mirror or dark cover, may not reflect.
        </Txt>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: C.base } });
