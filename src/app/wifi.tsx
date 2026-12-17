import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/ui/Icon';
import { Divider, IconButton, Tabs, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

/** 10 Wi-Fi devices: planned for the final build. No invented devices here. */
export default function Wifi() {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar left={<IconButton icon="back" label="Back" onPress={() => router.replace('/scan')} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
        <Txt v="title" style={{ marginTop: 12 }}>Wi-Fi devices</Txt>
        <Txt v="caption" style={{ marginTop: 6 }}>Coming in the next build</Txt>
        <View style={styles.card}>
          <Icon name="wifi" color={C.focus} />
          <Txt v="bodyStrong" style={{ marginTop: 12 }}>Find cameras on this Wi-Fi</Txt>
          <Txt v="body" style={{ color: C.muted, marginTop: 6 }}>
            The network check will list devices that offer a camera video stream (ONVIF, RTSP on port 554) or an unnamed web stream, and help you find them in the room.
          </Txt>
        </View>
        <Divider />
        <Txt v="caption" style={{ marginTop: 16 }}>
          Only devices on the same Wi-Fi can be listed. A camera on mobile data, or one that only records to a memory card, won’t appear here. The object scan finds those by their lens.
        </Txt>
      </ScrollView>
      <View style={{ paddingBottom: insets.bottom + 16 }}>
        <Tabs
          centered
          value="wifi"
          onChange={(k) => k !== 'wifi' && router.replace(k === 'object' ? '/scan' : '/infrared')}
          items={[{ key: 'infrared', label: 'Infrared' }, { key: 'object', label: 'Object' }, { key: 'wifi', label: 'Wi-Fi' }]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  card: { backgroundColor: C.raised, borderRadius: 16, padding: 20, marginVertical: 24 },
});
