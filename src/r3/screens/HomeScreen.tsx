import { Redirect, useIsFocused } from 'expo-router';
import { useState } from 'react';

import { db, usePlaces } from '../data';
import { COMMON, PLACES } from '../data/copy';
import type { PanelMenu } from '../panels/find';
import { settingsPanels, type SettingsPanels } from '../panels/settings';
import { Menu, PanelHeader, RippleDots, ScanButton } from '../parts';
import { PanelScreen, TopBar, usePane, usePanels } from '../shell';
import { InSpace, Loading, Notice } from './common';
import { links, openCamera, up } from './links';
import { lastRoom } from './lists';

type Panels = { scan: undefined } & SettingsPanels;

/** /r3/home: the room that was scanned last, or 010 as long as nothing was. */
export function HomeScreen({ beside }: {
  /** The right half of a wide window, while the places on the left are the page: nothing is opened by itself, back leaves the app. */
  beside?: () => void;
} = {}) {
  const wide = usePane() === 'detail';
  const inFront = useIsFocused();
  const { state, places } = usePlaces();
  const nav = usePanels<Panels>(state === 'ready' ? 'scan' : null);
  const [choice, setChoice] = useState<PanelMenu | null>(null); // a menu of Settings
  const last = state === 'ready' ? lastRoom(places) : null;
  // In the place of this page, so that back goes room, place, places, and out
  if (last && inFront && !beside) return <Redirect href={links.room(last.placeId, last.roomId)} />;
  const sub = state === 'ready' ? (places.length === 0 ? PLACES.none : PLACES.count(places.length)) : undefined;
  return (
    <PanelScreen<Panels>
      nav={nav}
      // No photos button: there are none before the first scan
      top={wide ? undefined : <TopBar title={PLACES.title} sub={sub} onBack={up.toPlaces} onSettings={() => nav.open('settings')} />}
      stage={(space) => (
        <InSpace space={space}>
          {state === 'failed' ? <Notice title={PLACES.failed} actions={[{ label: COMMON.tryAgain, onPress: () => void db.open() }]} />
            : state === 'ready' && (!last || beside) ? <RippleDots width={space.width} running={inFront} /> : <Loading />}
        </InSpace>
      )}
      panels={{
        scan: {
          label: PLACES.newScan, padBottom: 0,
          render: () => <PanelHeader title={PLACES.newScan} sub={PLACES.newScanSub} right={<ScanButton onPress={() => openCamera()} />} />,
        },
        ...settingsPanels({ nav, onMenu: setChoice }),
      }}
      menu={<Menu anchor={choice?.anchor ?? null} items={choice?.items ?? []} onClose={() => setChoice(null)} label={choice?.label} />}
      onBack={beside ?? up.toPlaces}
    />
  );
}
