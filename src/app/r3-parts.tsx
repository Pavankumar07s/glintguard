import { router } from 'expo-router';
import { type ReactNode, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSettings } from '@/lib/settings';
import { fx, headphonesOn } from '@/r3/fx';
import {
  ActionTiles, type Anchor, CameraPill, Chip, Chips, CompareSlider, EdgeArrow, FactStrip, Field, type FindState, Glass, Group, HoldRing, Icon,
  ICON_NAMES, Logo, MainButton, Marker, Menu, message, MessageHost, ModeTabs, Panel, PanelHeader, ProgressRing, RippleDots, RoundButton, Row,
  ScanButton, Shutter, Spinner, SpotCard, StateBadge, STATES, StepList, SwitchDisc, Thumb, Txt, TXT_TYPES, type TxtType, ValueRow,
  type VoiceState, WaveBar, withMessage, ZoomSteps,
} from '@/r3/parts';
import { motion, SeriousContext, useFrames, useReducedMotion, useSpring } from '@/r3/springs';
import { EVENTS, type FxName, K, R, SPRING, type SpringName } from '@/r3/tokens';
import { sayAbout } from '@/r3/voice';

const PHOTO = {
  clock: require('../../assets/r3/photos/alarm-clock.jpg'),
  lens: require('../../assets/r3/photos/lens-close-up.jpg'),
  vent: require('../../assets/r3/photos/air-vent.jpg'),
};
const MODES = [{ key: 'room', label: 'Room' }, { key: 'object', label: 'Object' }, { key: 'dark', label: 'Dark' }, { key: 'wifi', label: 'Wi-Fi' }];
const COLOURS = Object.entries(K) as [string, string][];
const TYPES = Object.keys(TXT_TYPES) as TxtType[];
const EVENT_NAMES = Object.keys(EVENTS) as FxName[];
const STATE_NAMES = Object.keys(STATES) as FindState[];
const VOICES: VoiceState[] = ['quiet', 'listen', 'think', 'talk'];
const PILLS = ['words', 'warning', 'coverage', 'directions', 'here', 'options'] as const;
const wait = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Txt t="section" heading style={styles.side}>{title}</Txt>
      {children}
    </View>
  );
}
const Name = ({ children }: { children: string }) => <Txt t="hint" color={K.text2} style={styles.side}>{children}</Txt>;

/** Developer page: every colour, type style, icon, part and event of the Round 3 design, by name. Everything here is a sample. */
export default function PartsPage() {
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const st = useSettings();
  const [serious, setSerious] = useState(false);
  const [menu, setMenu] = useState<Anchor | null>(null);
  const [look, setLook] = useState('auto');
  const [panel, setPanel] = useState<'room' | 'find' | 'rename' | null>(null);
  const [stop, setStop] = useState(1);
  const [arrow, setArrow] = useState<{ tone: 'green' | 'orange'; turn: number; distance?: string } | null>(null);
  const [name, setName] = useState('');

  return (
    <SeriousContext value={serious}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 120 }} keyboardShouldPersistTaps="handled">
          <View style={styles.bar}>
            <RoundButton icon="back" label="Back" size={46} onPress={() => router.back()} />
            <View style={styles.flex}>
              <Txt t="barTitle" heading>Round 3 parts</Txt>
              <Txt t="hint" color={K.text2}>Samples only</Txt>
            </View>
          </View>

          <Section title="Switches">
            <View style={styles.pad}>
              <Group>
                <ValueRow
                  title="Animations" value={still ? 'Removed' : 'On'}
                  onPress={() => motion.force(still ? false : true)}
                />
                <ValueRow title="Follow the phone's setting" onPress={() => motion.force(null)} />
                <ValueRow title="Serious (no bounce)" value={serious ? 'On' : 'Off'} onPress={() => setSerious(!serious)} />
              </Group>
            </View>
          </Section>

          <Section title="Events">
            <Name>{`sayFinds ${st.sayFinds}, beeps ${st.beeps}, sounds ${st.sounds ? 'on' : 'off'}, touch ${st.touch ? 'on' : 'off'}, headphones ${headphonesOn() ? 'on' : 'off'}`}</Name>
            <Name>Tap: as the app would play it. Finds stay silent when the settings say so.</Name>
            <Chips style={styles.side}>
              {EVENT_NAMES.map((n) => <EventChip key={n} name={n} />)}
            </Chips>
            <Name>The same, not about a find</Name>
            <Chips style={styles.side}>
              <EventChip name="arrive" other />
              {[0, 0.3, 0.6, 1].map((level) => <EventChip key={level} name="near" other level={level} />)}
            </Chips>
            <Name>Voice</Name>
            <Chips style={styles.side}>
              <Chip label="Hold still." onPress={() => sayAbout('Hold still.', 'other')} />
              <Chip
                label="Words about a find"
                onPress={() => {
                  if (!sayAbout('There is something to look at.', 'find')) message.show({ text: 'Staying quiet' });
                }}
              />
            </Chips>
          </Section>

          <Section title="Colours">
            <View style={styles.swatches}>
              {COLOURS.map(([n, v]) => (
                <View key={n} style={styles.swatch}>
                  <View style={styles.chess}><View style={[styles.fill, { backgroundColor: v }]} /></View>
                  <Txt t="hint">{n}</Txt>
                  <Txt t="hint" color={K.text2}>{v}</Txt>
                </View>
              ))}
            </View>
          </Section>

          <Section title="Type">
            {TYPES.map((t) => (
              <View key={t} style={styles.side}>
                <Txt t={t}>Nothing found 0123</Txt>
                <Txt t="hint" color={K.text2}>{`${t}, ${TXT_TYPES[t].fontSize} / ${TXT_TYPES[t].lineHeight}`}</Txt>
              </View>
            ))}
          </Section>

          <Section title="Icons">
            <View style={styles.swatches}>
              {ICON_NAMES.map((n) => (
                <View key={n} style={styles.icon}>
                  <Icon name={n} size={26} />
                  <Txt t="hint" color={K.text2} center>{n}</Txt>
                </View>
              ))}
            </View>
          </Section>

          <Section title="Logo"><LogoMoves /></Section>

          <Section title="Glass">
            <View style={styles.wall}>
              {(['pill', 'card', 'menu', 'message'] as const).map((l) => <Glass key={l} look={l} style={styles.glass}><Txt t="pill">{l}</Txt></Glass>)}
              <Glass look="button" radius={24} style={styles.glassRound}><Icon name="mic" /></Glass>
            </View>
          </Section>

          <Section title="Buttons">
            <View style={[styles.pad, styles.gap]}>
              <Name>MainButton</Name>
              <MainButton label="Start" onPress={() => {}} />
              <MainButton label="Working" busy onPress={() => {}} />
              <MainButton label="Second choice" tone="tile" onPress={() => {}} />
              <Name>ActionTiles</Name>
              <ActionTiles
                items={[
                  { key: 'go', label: 'Take me there', icon: 'navigate', value: '3.4 m', onPress: () => {} },
                  { key: 'cam', label: 'It’s a camera', icon: 'cam', onPress: () => {} },
                  { key: 'ok', label: 'It’s fine', icon: 'check', onPress: () => {} },
                ]}
              />
              <ActionTiles items={[{ key: 'a', label: 'Scan it now', icon: 'scan', onPress: () => {} }, { key: 'b', label: 'Leave it', icon: 'check', onPress: () => {} }]} />
              <Name>ScanButton, RoundButton</Name>
              <View style={styles.row}>
                <ScanButton onPress={() => {}} />
                <ScanButton label="Add room" logo={false} onPress={() => {}} />
              </View>
              <View style={styles.row}>
                <RoundButton icon="mic" label="Talk to GlintGuard" onPress={() => {}} />
                <RoundButton icon="torch" label="Torch" on toggles onPress={() => {}} />
                <RoundButton icon="options" label="Camera options" size={44} onPress={() => {}} />
                <RoundButton icon="back" label="Back" size={44} plain onPress={() => {}} />
                <RoundButton label="See your photos" image={PHOTO.clock} onPress={() => {}} />
              </View>
            </View>
          </Section>

          <Section title="Camera"><CameraParts /></Section>

          <Section title="EdgeArrow">
            <Chips style={styles.side}>
              <Chip label="Find, left" onPress={() => setArrow({ tone: 'orange', turn: -60 })} />
              <Chip label="Find, behind" onPress={() => setArrow({ tone: 'orange', turn: 170 })} />
              <Chip label="Spot, right" onPress={() => setArrow({ tone: 'green', turn: 70 })} />
              <Chip label="With a distance" onPress={() => setArrow({ tone: 'green', turn: -40, distance: '3.4 m' })} />
              <Chip label="Hide" onPress={() => setArrow(null)} />
            </Chips>
          </Section>

          <Section title="Markers">
            <View style={[styles.wall, styles.markers]}>
              {STATE_NAMES.map((s) => <MarkerSample key={s} state={s} />)}
            </View>
            {STATE_NAMES.map((s) => (
              <View key={s} style={[styles.row, styles.side]}><StateBadge state={s} /><Txt t="pill" color={STATES[s].textColor}>{`${STATES[s].words} (${s})`}</Txt></View>
            ))}
          </Section>

          <Section title="Rows">
            <Row first title="Alarm clock" sub="Likely a camera" subColor={K.orangeText} value="3.4 m" thumb={<Thumb image={PHOTO.clock} />} onPress={() => {}} />
            <Row title="Behind the curtain" sub="Not seen yet" subColor={K.mint} thumb={<Thumb add="green" />} onPress={() => {}} />
            <Row title="Earlier scans" sub="One more, yesterday" thumb={<Thumb icon="clock" />} onPress={() => {}} />
            <View style={styles.pad}>
              <Group>
                <ValueRow title="How closely to look" value={look === 'auto' ? 'Auto' : look === 'low' ? 'Low' : 'High'} opens="menu" onPress={setMenu} />
                <ValueRow title="Help" opens="page" onPress={() => {}} />
                <ValueRow title="Delete every scan" danger onPress={() => {}} />
              </Group>
            </View>
            <Discs />
          </Section>

          <Section title="Facts and photos">
            <View style={[styles.pad, styles.gap]}>
              <FactStrip facts={[{ label: 'Shines back', value: 'Yes' }, { label: 'Seen from', value: '1 side' }, { label: 'Light', value: 'Low' }]} />
              <Name>CompareSlider: two different sample photos, so the line is easy to see</Name>
              <CompareSlider on={PHOTO.lens} off={PHOTO.vent} name="two samples" />
            </View>
          </Section>

          <Section title="WaveBar"><Replay /></Section>
          <Section title="RippleDots"><RippleDots /></Section>

          <Section title="Field, Chip, StepList">
            <View style={[styles.pad, styles.gap]}>
              <Field label="Name" placeholder="Name" value={name} onChange={setName} />
              <Choices />
            </View>
            <Steps />
          </Section>

          <Section title="Message">
            <Chips style={styles.side}>
              <Chip label="Words" onPress={() => message.show({ text: 'Result saved without the picture' })} />
              <Chip
                label="Undo"
                onPress={() => {
                  fx('off');
                  message.show({ text: 'Bathroom deleted', action: 'Undo', onAction: () => message.show({ text: 'Put back', icon: 'ok' }) });
                }}
              />
              <Chip label="Work, then done" onPress={() => void withMessage({ doing: 'Making the PDF', done: 'Saved', failed: 'Not enough space' }, () => wait(1700))} />
              <Chip
                label="Work, then failed"
                onPress={() => void withMessage({ doing: 'Making the PDF', done: 'Saved', failed: 'Not enough space' }, async () => {
                  await wait(1200);
                  throw new Error('sample');
                })}
              />
            </Chips>
          </Section>

          <Section title="Panel">
            <Chips style={styles.side}>
              <Chip label="Room (three heights)" onPress={() => setPanel('room')} />
              <Chip label="Find" onPress={() => setPanel('find')} />
              <Chip label="Rename" onPress={() => setPanel('rename')} />
              <Chip label="Close" onPress={() => setPanel(null)} />
            </Chips>
          </Section>

          <Section title="Springs"><Springs /></Section>
        </ScrollView>

        <EdgeArrow shown={arrow !== null} turn={arrow?.turn ?? 0} tone={arrow?.tone} distance={arrow?.distance} />
        <Panel
          open={panel !== null} id={panel ?? 'find'} heights={panel === 'room' ? 'room' : 'fit'} stop={stop} onStop={setStop} serious={serious}
          onClose={panel === 'room' ? undefined : () => setPanel(panel === 'rename' ? 'room' : null)}
        >
          {panel === 'room' ? (
            <>
              <PanelHeader
                title="Bedroom" sub="1 not sure" subColor={K.amberText} titleSpoken="Bedroom, room options" onTitle={() => setPanel('rename')}
                right={<ScanButton onPress={() => setPanel(null)} />}
              />
              {Array.from({ length: 12 }, (_, i) => <Row key={i} first={i === 0} title={`Sample ${i + 1}`} sub="No lens seen" thumb={<Thumb icon="check" />} onPress={() => setPanel('find')} />)}
            </>
          ) : panel === 'rename' ? (
            <>
              <PanelHeader title="Rename the room" onBack={() => setPanel('room')} />
              <View style={[styles.pad, styles.gap]}>
                <Field label="Name" placeholder="Name" value={name} onChange={setName} />
                <MainButton label="Save" sound="done" onPress={() => setPanel('room')} />
              </View>
            </>
          ) : (
            <>
              <PanelHeader title="Air vent" sub="Not sure" subColor={K.amberText} onClose={() => setPanel(null)} />
              <View style={[styles.pad, styles.gap]}>
                <ActionTiles items={[{ key: 'side', label: 'Look from the side', icon: 'again', onPress: () => {} }, { key: 'ok', label: 'It’s fine', icon: 'check', onPress: () => {} }]} equal />
                <FactStrip facts={[{ label: 'Shines back', value: 'Faintly' }, { label: 'Seen from', value: '1 side' }]} />
                <Txt t="note" color={K.text2}>It could be a screw or a bit of glass. A second look from the side usually settles it.</Txt>
              </View>
            </>
          )}
        </Panel>
        <MessageHost />
        <Menu
          anchor={menu} onClose={() => setMenu(null)} width={236} label="How closely to look"
          items={[['low', 'Low', 'Fewer false alarms'], ['auto', 'Auto', 'Best for most rooms'], ['high', 'High', 'Marks anything shiny']].map(([key, label, sub]) => ({
            key, label, sub, checked: look === key, onPress: () => setLook(key),
          }))}
        />
      </View>
    </SeriousContext>
  );
}

function EventChip({ name, other, level }: { name: FxName; other?: boolean; level?: number }) {
  return <Chip sound={null} label={level === undefined ? name : `${name} ${level}`} onPress={() => fx(name, { about: other ? 'other' : undefined, level })} />;
}

function LogoMoves() {
  const part = useSpring(0, 'oa');
  const slide = useSpring(0, 'mnu');
  const turn = useSpring(0, 'mnu');
  const flip = (s: typeof part, to: number) => s.to(s.target() === 0 ? to : 0);
  return (
    <View style={[styles.row, styles.side]}>
      <Logo size={72} label="GlintGuard" part={part.value} slide={slide.value} turn={turn.value} color={K.green} />
      <Chips style={styles.flex}>
        <Chip label="Part" onPress={() => flip(part, 14)} />
        <Chip label="Slide" onPress={() => flip(slide, 8)} />
        <Chip label="Turn" onPress={() => flip(turn, 90)} />
      </Chips>
    </View>
  );
}

function CameraParts() {
  const [pill, setPill] = useState<(typeof PILLS)[number]>('words');
  const [mode, setMode] = useState('room');
  const [zoom, setZoom] = useState(1);
  const [shutter, setShutter] = useState<'ready' | 'scan' | 'paused' | 'stop'>('ready');
  const [voice, setVoice] = useState<VoiceState>('talk');
  const [spot, setSpot] = useState(true);
  const [held, setHeld] = useState(true);
  const began = useRef(0);
  const seconds = () => performance.now() / 1000 - began.current;
  // A pretend turn round the room, for the strip only
  const heading = () => (seconds() * 24) % 360;
  const bins = () => Array.from({ length: 36 }, (_, i) => i * 10 < seconds() * 24);
  return (
    <View style={styles.gap}>
      <View style={[styles.wall, styles.camera]}>
        <CameraPill
          text={pill === 'warning' ? 'Slow down a little' : pill === 'words' ? 'Press to scan the room' : 'Spot 1 of 3'}
          warn={pill === 'warning'}
          coverage={pill === 'coverage' ? { bins, heading, finds: [40] } : null}
          directions={
            pill === 'directions' ? { title: 'On your right', sub: 'Spot 2 of 3', turn: () => 60 + 20 * Math.sin(seconds()) }
              : pill === 'here' ? { title: 'Right here', sub: 'Alarm clock', turn: 0, here: true } : null
          }
          options={pill === 'options' ? <View style={styles.options}><Discs small /></View> : null}
        />
        <HoldRing x={196} y={290} shown={held} progress={() => (seconds() / 1.9) % 1} />
      </View>
      <Name>CameraPill</Name>
      <Chips style={styles.side}>
        {PILLS.map((p) => (
          <Chip
            key={p} label={p} on={pill === p}
            onPress={() => {
              began.current = performance.now() / 1000;
              setPill(p);
            }}
          />
        ))}
      </Chips>
      <Name>HoldRing</Name>
      <Chips style={styles.side}><Chip label="shown" on={held} onPress={() => setHeld(!held)} /></Chips>
      <Name>ZoomSteps, ModeTabs</Name>
      <ZoomSteps zoom={zoom} onStep={setZoom} />
      <ModeTabs modes={MODES} value={mode} onChange={setMode} />
      <Name>Shutter</Name>
      <View style={styles.shutter}>
        <Shutter mode={shutter} voice={voice} label="Sample shutter" onPress={() => setShutter(shutter === 'ready' ? 'scan' : 'ready')} />
      </View>
      <Chips style={styles.side}>
        {(['ready', 'scan', 'paused', 'stop'] as const).map((m) => <Chip key={m} label={m} on={shutter === m} onPress={() => setShutter(m)} />)}
        {VOICES.map((v) => (
          <Chip
            key={v} label={v} on={shutter === 'scan' && voice === v}
            onPress={() => {
              setVoice(v);
              setShutter('scan');
            }}
          />
        ))}
      </Chips>
      <Name>SpotCard</Name>
      <View style={styles.pad}><SpotCard title="Beside the bed" reason="Most cameras are pointed at the bed" spot={2} total={3} shown={spot} onSkip={() => setSpot(false)} /></View>
      <Chips style={styles.side}><Chip label="shown" on={spot} onPress={() => setSpot(!spot)} /><Chip camera label="Why move?" onPress={() => {}} /></Chips>
      <Name>ProgressRing, Spinner</Name>
      <View style={[styles.row, styles.side]}><ProgressRing value={0.66} /><Spinner /></View>
    </View>
  );
}

function MarkerSample({ state }: { state: FindState }) {
  const [on, setOn] = useState(false);
  return <Marker state={state} name="Sample" selected={on} onPress={() => setOn(!on)} />;
}

function Discs({ small }: { small?: boolean }) {
  const [on, setOn] = useState({ voice: true, sound: true, grid: false, lock: false });
  const size = small ? 52 : 62;
  return (
    <View style={styles.discs}>
      <SwitchDisc size={size} icon="voice" label="Voice" on={on.voice} onChange={(voice) => setOn({ ...on, voice })} />
      <SwitchDisc size={size} icon="sound" label="Sounds" on={on.sound} onChange={(sound) => setOn({ ...on, sound })} />
      <SwitchDisc size={size} icon="grid" label="Grid" offLabel="No grid" on={on.grid} onChange={(grid) => setOn({ ...on, grid })} />
      <SwitchDisc size={size} icon="touch-id" label="App lock" on={on.lock} onChange={(lock) => setOn({ ...on, lock })} />
    </View>
  );
}

function Replay() {
  const [at, setAt] = useState(1);
  const [playing, setPlaying] = useState(false);
  const began = useRef(0);
  const position = () => (playing ? Math.min(1, performance.now() / 1000 / 6 - began.current) : at);
  return (
    <WaveBar
      title="Replay the scan" time="0:06" finds={[0.69]} playing={playing} position={position}
      onPlay={() => {
        const from = position() >= 1 ? 0 : position();
        began.current = performance.now() / 1000 / 6 - from;
        setAt(position());
        setPlaying(!playing);
      }}
      onSeek={(p) => {
        setPlaying(false);
        setAt(p);
      }}
    />
  );
}

function Choices() {
  const [on, setOn] = useState<Record<string, boolean>>({ Bedroom: true });
  return <Chips>{['Bedroom', 'Bathroom', 'Living room', 'Kitchen'].map((c) => <Chip key={c} label={c} on={!!on[c]} onPress={() => setOn({ ...on, [c]: !on[c] })} />)}</Chips>;
}

function Steps() {
  const [done, setDone] = useState<Record<string, boolean>>({ photo: true });
  return (
    <StepList
      steps={[
        { key: 'photo', title: 'Photograph it', sub: 'From far away, then close up.', done: !!done.photo },
        { key: 'touch', title: 'Don’t touch or unplug it', sub: 'It’s evidence.', done: !!done.touch },
        { key: 'call', title: 'Call the police', sub: 'Ask them for a report number.', done: !!done.call },
      ]}
      onToggle={(key, d) => setDone({ ...done, [key]: d })}
    />
  );
}

/** A dot for each token spring. Tap one to send it over, and again halfway: it must turn round without a jolt. */
function Springs() {
  return <View>{(Object.keys(SPRING) as SpringName[]).map((n) => <SpringRow key={n} name={n} />)}</View>;
}

function SpringRow({ name }: { name: SpringName }) {
  const s = useSpring(0, name);
  const [busy, setBusy] = useState(false);
  useFrames(busy, 30);
  return (
    <View>
      <Row
        first title={name} sub={`${SPRING[name].stiffness} / ${SPRING[name].damping}`}
        onPress={() => {
          setBusy(true);
          s.to(s.target() === 0 ? 1 : 0, { onEnd: (arrived) => arrived && setBusy(false) });
        }}
      />
      <View pointerEvents="none" style={[styles.dot, { left: 150 + s.now().x * 170 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.night },
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 16 },
  section: { gap: 12, paddingTop: 28 },
  side: { marginHorizontal: 20 },
  pad: { marginHorizontal: 16 },
  gap: { gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 14 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginHorizontal: 20 },
  swatch: { width: 104 },
  chess: { height: 44, borderRadius: R.thumb, overflow: 'hidden', backgroundColor: '#7A6A58' },
  fill: { flex: 1 },
  icon: { width: 78, alignItems: 'center', gap: 6 },
  // A light wall: the hardest thing to read over
  wall: { marginHorizontal: 0, padding: 16, gap: 10, backgroundColor: '#CFC4B4' },
  glass: { padding: 14, alignSelf: 'flex-start' },
  glassRound: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  camera: { height: 350, alignItems: 'stretch' },
  options: { flex: 1, justifyContent: 'flex-end', paddingBottom: 20 },
  markers: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-around' },
  discs: { flexDirection: 'row', marginHorizontal: 12 },
  shutter: { alignItems: 'center', paddingVertical: 52 },
  dot: { position: 'absolute', top: 18, width: 16, height: 16, borderRadius: 8, backgroundColor: K.green },
});
