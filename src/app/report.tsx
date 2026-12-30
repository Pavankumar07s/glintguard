import { router } from 'expo-router';
import { ScrollView, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { reportTemplate, useExplanation } from '@/lib/explain';
import { ObjectRecord, store, useStore } from '@/lib/store';
import { useSettings } from '@/lib/settings';
import { AiCardView } from '@/ui/AiCard';
import { Icon } from '@/ui/Icon';
import { Divider, IconButton, PrimaryButton, Row, SectionHead, TextButton, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

const NOT_CHECKED = 'Bathroom, wardrobe, air vent, ceiling corners';

/** 11 Room report: what was checked this session, what needs a look, what is still unchecked. */
export default function Report() {
  const insets = useSafeAreaInsets();
  const { objects, network, room, light } = useStore();
  const twoLightOn = useSettings().twoLight;
  const roomLook = room ? room.spots.filter((s) => s.band === 'look_closer') : [];
  const devices = network && network.ok ? network.devices : [];
  const netReview = devices.filter((d) => d.category === 'review');
  const toCheck = objects.filter((o) => o.result.flaggedCount > 0);
  const uncertain = objects.filter((o) => o.result.flaggedCount === 0 && o.result.uncertainCount > 0);
  const clear = objects.filter((o) => o.result.flaggedCount === 0 && o.result.uncertainCount === 0);
  // Lights-off test: one row, filed by band (a reaction needs a look; steady or can't tell is uncertain)
  const lightSection = !light ? null : light.band === 'reacted' || light.band === 'possible' ? 'check' : light.band === 'none' ? 'clear' : 'uncertain';
  const lightRow = light ? (
    <View>
      {/* the stored verdict isn't reopened (the test screen starts fresh), so no "open" chevron */}
      <Row title="Lights-off test" subtitle={light.title} subtitleTone={lightSection === 'check' ? 'focus' : 'muted'} trailing={<TextButton label="Run again" onPress={() => router.push('/dark-trigger')} />} />
      <Divider />
    </View>
  ) : null;
  const scanned = objects.length > 0 || devices.length > 0 || !!room;
  // called on every render (rules of hooks); null facts when nothing was scanned
  const summary = useExplanation(
    () => scanned
      ? reportTemplate({
          objects: objects.map((o) => ({ name: o.name, flagged: o.result.flaggedCount, uncertain: o.result.uncertainCount })),
          room: room ? { coveredDeg: room.coveredDeg, look: roomLook.length } : null,
          wifi: network && network.ok ? { devices: devices.length, review: netReview.length } : null,
          notChecked: NOT_CHECKED,
        })
      : null,
    'report',
  );

  const open = (o: ObjectRecord) => {
    store.open(o.scanId);
    router.push('/result');
  };
  const exportReport = () => {
    const line = (o: ObjectRecord) =>
      `- ${o.name}: ${o.result.flaggedCount ? `${o.result.flaggedCount} spot(s) to check` : o.result.uncertainCount ? 'uncertain reflections' : 'nothing flagged'} (${o.result.views} views, ${new Date(o.at).toLocaleTimeString()})`;
    const msg = [
      `GlintGuard room report — ${new Date().toLocaleString()}`,
      `${objects.length} object(s) checked on this phone.`,
      '',
      room ? `Room scan: ${room.coveredDeg}° covered, ${roomLook.length} spot(s) to check${roomLook.map((s) => `\n- ${Math.round(s.relBearing)}° from start, ${Math.round(s.elevation)}° elevation: ${s.reasons[0] ?? ''}`).join('')}` : 'Room scan: not done.',
      devices.length ? `${devices.length} Wi-Fi device(s) checked on ${network && network.ok ? network.network.subnet : ''}.` : 'Wi-Fi not checked.',
      light ? `Lights-off test: ${light.title}` : '',
      // the model's text only once it passed validation; a draft or fallback exports the standard summary
      '',
      summary.template
        ? summary.source === 'model'
          ? `Summary (written on this phone by ${summary.modelName ?? 'the on-device model'}; the measurements below are what count):\n${summary.text}`
          : `Summary:\n${summary.template}`
        : '',
      '',
      // never "none" while the screen lists the Lights-off test under To check
      toCheck.length || netReview.length || lightSection === 'check'
        ? `To check:\n${[...toCheck.map(line), ...netReview.map((d) => `- ${d.name} (${d.ip}): ${d.reasons[0] ?? 'camera-like device'}`), ...(lightSection === 'check' ? ['- Lights-off test'] : [])].join('\n')}`
        : 'To check: none',
      uncertain.length ? `Uncertain:\n${uncertain.map(line).join('\n')}` : '',
      clear.length ? `Nothing flagged:\n${clear.map(line).join('\n')}` : '',
      `Not checked yet: ${NOT_CHECKED}`,
      '',
      'This can’t confirm a room is free of cameras.',
    ].filter(Boolean).join('\n');
    Share.share({ message: msg });
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar left={<IconButton icon="back" label="Back" onPress={() => router.back()} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
        <Txt v="title" style={{ marginTop: 12 }}>Room report</Txt>
        <Txt v="caption" style={{ marginTop: 6 }}>
          {!scanned
            ? light ? 'Lights-off test done.' : 'Nothing scanned yet in this room.'
            : `${objects.length} object${objects.length === 1 ? '' : 's'}${devices.length ? ` and ${devices.length} device${devices.length === 1 ? '' : 's'}` : ''} checked${room ? ` · room scan ${room.coveredDeg}°` : ''}${light ? ' · lights-off test done' : ''}`}
        </Txt>
        {scanned && summary.text ? <AiCardView title="SUMMARY" state={summary} onGetAi={() => router.push('/settings')} /> : null}
        <View style={{ height: 24 }} />

        <SectionHead title="To check" count={toCheck.length + netReview.length + (roomLook.length ? 1 : 0) + (lightSection === 'check' ? 1 : 0)} />
        <Divider />
        {lightSection === 'check' ? lightRow : null}
        {roomLook.length ? (
          <View>
            <Row title="Room scan" subtitle={`${roomLook.length} spot${roomLook.length > 1 ? 's' : ''} to check · ${room?.coveredDeg}° covered`} subtitleTone="focus" onPress={() => router.push('/room-result')} trailing={<Icon name="open" color={C.muted} />} />
            <Divider />
          </View>
        ) : null}
        {netReview.map((d) => (
          <View key={d.ip}>
            <Row title={d.name} subtitle={d.reasons[0] ?? 'Camera-like device on this Wi-Fi'} subtitleTone="focus" onPress={() => router.push('/wifi')} trailing={<Icon name="open" color={C.muted} />} />
            <Divider />
          </View>
        ))}
        {toCheck.map((o) => (
          <View key={o.scanId}>
            <Row title={o.name} subtitle={`${o.result.flaggedCount} spot${o.result.flaggedCount > 1 ? 's' : ''} to check`} subtitleTone="focus" onPress={() => open(o)} trailing={<Icon name="open" color={C.muted} />} />
            <Divider />
          </View>
        ))}

        {uncertain.length || lightSection === 'uncertain' ? (
          <>
            <View style={{ height: 16 }} />
            <SectionHead title="Uncertain" count={uncertain.length + (lightSection === 'uncertain' ? 1 : 0)} />
            <Divider />
            {lightSection === 'uncertain' ? lightRow : null}
            {uncertain.map((o) => (
              <View key={o.scanId}>
                <Row title={o.name} subtitle="Reflections with several possible causes" onPress={() => open(o)} trailing={<Icon name="open" color={C.muted} />} />
                <Divider />
              </View>
            ))}
          </>
        ) : null}

        {clear.length || lightSection === 'clear' ? (
          <>
            <View style={{ height: 16 }} />
            <SectionHead title="Nothing flagged" count={clear.length + (lightSection === 'clear' ? 1 : 0)} />
            <Divider />
            {lightSection === 'clear' ? lightRow : null}
            {clear.map((o) => (
              <View key={o.scanId}>
                <Row title={o.name} subtitle="No lens-like reflections in this scan" onPress={() => open(o)} trailing={<Icon name="open" color={C.muted} />} />
                <Divider />
              </View>
            ))}
          </>
        ) : null}

        <View style={{ height: 16 }} />
        <SectionHead title="Not checked yet" />
        <Divider />
        <Row title={NOT_CHECKED} trailing={<TextButton label="Scan" onPress={() => router.dismissTo('/scan')} />} />
        {!network ? (
          <>
            <Divider />
            <Row title="Devices on this Wi-Fi" trailing={<TextButton label="Check" onPress={() => router.push('/wifi')} />} />
          </>
        ) : null}
        {!light ? (
          <>
            <Divider />
            <Row title="Lights-off test" trailing={<TextButton label="Check" onPress={() => router.push('/dark-trigger')} />} />
          </>
        ) : null}
        {twoLightOn ? (
          <>
            <Divider />
            <Row title="Two-light lens test" subtitle="Front camera and screen, 20–40 cm" trailing={<TextButton label="Check" onPress={() => router.push('/twolight')} />} />
          </>
        ) : null}
        <Divider />
      </ScrollView>
      <View style={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 24 }}>
        <Txt v="caption" style={{ marginBottom: 12 }}>This can’t confirm a room is free of cameras.</Txt>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <TextButton label="Keep scanning" icon="rescan" onPress={() => router.dismissTo('/scan')} style={{ marginLeft: -12 }} />
          <PrimaryButton label="Export report" onPress={exportReport} disabled={!scanned && !light} style={{ flex: 1, marginLeft: 8 }} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: C.base } });
