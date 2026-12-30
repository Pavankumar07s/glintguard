import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { NetDevice, NetProgress } from '@glint';
import { feedback } from '@/lib/feedback';
import { wifiTemplate } from '@/lib/explain';
import { store, useStore } from '@/lib/store';
import { links } from '@/r3/screens/links';
import { instead } from '@/r3/shell/instead';
import { AiCard } from '@/ui/AiCard';
import { Icon } from '@/ui/Icon';
import { Divider, IconButton, ModeTabs, SectionHead, Tabs, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, T } from '@/ui/theme';

/** 10 Wi-Fi devices: who is on this network, and which ones behave like cameras. */
function Wifi() {
  const insets = useSafeAreaInsets();
  const { network } = useStore();
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<NetProgress | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [showAllOrdinary, setShowAllOrdinary] = useState(false);
  const started = useRef(false);

  const run = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setProg({ step: 'discover', message: 'Asking devices to identify themselves…' });
    try {
      const r = await Glint.scanNetwork();
      store.setNetwork(r);
      if (r.ok) {
        const n = r.devices.filter((d) => d.category === 'review').length;
        if (n > 0) { feedback.alert(); feedback.say(n === 1 ? 'One device to review.' : `${n} devices to review.`); }
        else feedback.done();
        const first = r.devices.find((d) => d.category === 'review');
        setOpen(first?.ip ?? null);
      }
    } catch (e) {
      store.setNetwork({ ok: false, reason: String(e) });
    } finally {
      setBusy(false);
      setProg(null);
    }
  }, [busy]);

  useEffect(() => {
    const sub = Glint.addListener('onNetProgress', (p) => setProg(p));
    return () => sub.remove();
  }, []);
  useFocusEffect(
    useCallback(() => {
      if (!started.current && !network) { started.current = true; run(); }
    }, [network, run]),
  );

  const ok = network && network.ok ? network : null;
  const review = ok ? ok.devices.filter((d) => d.category === 'review') : [];
  const unknown = ok ? ok.devices.filter((d) => d.category === 'unknown') : [];
  const ordinary = ok ? ok.devices.filter((d) => d.category === 'ordinary') : [];
  const ordinaryShown = showAllOrdinary ? ordinary : ordinary.slice(0, 2);

  const device = (d: NetDevice) => {
    const isOpen = open === d.ip;
    const sub = d.reasons[0] ?? (d.kind || (d.ports.length ? `Open ports ${d.ports.join(', ')}` : 'No open services'));
    return (
      <View key={d.ip}>
        <Pressable onPress={() => setOpen(isOpen ? null : d.ip)} accessibilityRole="button" accessibilityState={{ expanded: isOpen }} style={styles.row}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={T.bodyStrong} numberOfLines={1}>{d.name}</Text>
            <Text style={[T.caption, d.category === 'review' && { color: C.focus }]} numberOfLines={2}>{sub}</Text>
          </View>
          <View style={{ transform: [{ rotate: isOpen ? '90deg' : '0deg' }] }}><Icon name="open" color={C.muted} /></View>
        </Pressable>
        {isOpen ? (
          <View style={styles.detail}>
            <Fact k="IP" v={d.ip} />
            {d.details.port ? <Fact k="PORT" v={d.details.port} /> : d.ports.length ? <Fact k="PORTS" v={d.ports.join(' · ')} /> : null}
            {d.details.service ? <Fact k="SERVICE" v={d.details.service} /> : null}
            {d.details.maker || d.details.model ? <Fact k="MAKER" v={[d.details.maker, d.details.model].filter(Boolean).join(' · ')} /> : null}
            {d.details.server ? <Fact k="SERVER" v={d.details.server} /> : null}
            {d.reasons.slice(1).map((r) => <Txt key={r} v="caption" style={{ marginTop: 4 }}>• {r}</Txt>)}
            {d.category !== 'ordinary' && ok ? (
              <AiCard compact scope={`net|${network?.at}|${d.ip}`} make={() => wifiTemplate(d, { role: ok.network.role, isolated: ok.isolated })} />
            ) : null}
            {d.category !== 'ordinary' ? (
              <TextButton label="Find it in the room" icon="focus" onPress={() => router.replace('/scan')} style={{ marginLeft: -12, marginTop: 4 }} />
            ) : null}
          </View>
        ) : null}
        <Divider />
      </View>
    );
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="back" label="Back" onPress={() => router.replace('/scan')} />}
        right={<IconButton icon="rescan" label="Scan the network again" onPress={run} disabled={busy} />}
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
        <Txt v="title" style={{ marginTop: 12 }}>Wi-Fi devices</Txt>
        <Txt v="mono" style={{ marginTop: 6 }}>
          {ok ? `${ok.network.role === 'hotspot' ? 'THIS HOTSPOT' : 'THIS WI-FI'} · ${ok.network.subnet} · ${ok.devices.length} DEVICE${ok.devices.length === 1 ? '' : 'S'}` : network && !network.ok ? 'NOT CONNECTED' : 'SCANNING'}
        </Txt>

        {busy ? (
          <View style={styles.progress} accessibilityLiveRegion="polite">
            <ActivityIndicator color={C.ink} />
            <View style={{ marginLeft: 12, flex: 1 }}>
              <Txt v="bodyStrong">{prog?.message ?? 'Scanning…'}</Txt>
              {prog?.total ? (
                <View style={styles.bar}><View style={[styles.barFill, { width: `${Math.round(((prog.done ?? 0) / prog.total) * 100)}%` }]} /></View>
              ) : null}
            </View>
          </View>
        ) : null}

        {network && !network.ok ? (
          <View style={styles.card}>
            <Icon name="wifi" color={C.muted} />
            <Txt v="bodyStrong" style={{ marginTop: 12 }}>Connect to the room’s Wi-Fi</Txt>
            <Txt v="caption" style={{ marginTop: 4 }}>{network.reason}. Join the Wi-Fi you were given, then scan again.</Txt>
          </View>
        ) : null}

        {ok && !busy ? (
          <>
            {ok.isolated ? (
              <View style={styles.card}>
                <Txt v="bodyStrong">This Wi-Fi hides other devices</Txt>
                <Txt v="caption" style={{ marginTop: 4 }}>
                  No other devices answered. Many hotels isolate guests from each other, so the network check can’t see cameras here. The object scan still works.
                </Txt>
              </View>
            ) : null}
            <View style={{ height: 24 }} />
            <SectionHead title="To review" count={review.length} />
            <Divider />
            {review.length ? review.map(device) : <Txt v="caption" style={{ paddingVertical: 12 }}>No camera-like devices found.</Txt>}
            {review.length ? null : <Divider />}
            {unknown.length ? (
              <>
                <View style={{ height: 16 }} />
                <SectionHead title="Unknown" count={unknown.length} />
                <Divider />
                {unknown.map(device)}
              </>
            ) : null}
            {ordinary.length ? (
              <>
                <View style={{ height: 16 }} />
                <SectionHead title="Likely ordinary" count={ordinary.length} />
                <Divider />
                {ordinaryShown.map(device)}
                {ordinary.length > ordinaryShown.length ? (
                  <TextButton label={`Show ${ordinary.length - ordinaryShown.length} more`} tone="muted" onPress={() => setShowAllOrdinary(true)} style={{ marginLeft: -12 }} />
                ) : null}
              </>
            ) : null}
          </>
        ) : null}

        <Txt v="caption" style={{ marginTop: 24 }}>
          Only devices on this Wi-Fi are listed. A camera on mobile data, or one that only records to a memory card, won’t appear here. Nothing is sent outside this network.
        </Txt>
      </ScrollView>
      <View style={{ paddingBottom: insets.bottom + 16 }}>
        <ModeTabs value="wifi" />
      </View>
    </View>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <View style={{ flexDirection: 'row', paddingVertical: 3 }}>
      <Text style={[T.label, { width: 72 }]}>{k}</Text>
      <Text style={[T.mono, { color: C.ink, flex: 1 }]}>{v}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  row: { minHeight: 56, paddingVertical: 10, flexDirection: 'row', alignItems: 'center' },
  detail: { paddingBottom: 12 },
  progress: { flexDirection: 'row', alignItems: 'center', marginTop: 24, backgroundColor: C.raised, borderRadius: 16, padding: 16 },
  bar: { height: 2, backgroundColor: C.rule, marginTop: 10, borderRadius: 1 },
  barFill: { height: 2, backgroundColor: C.focus, borderRadius: 1 },
  card: { backgroundColor: C.raised, borderRadius: 16, padding: 20, marginTop: 24 },
});

export default instead(Wifi, links.camera({ mode: 'wifi' }));
