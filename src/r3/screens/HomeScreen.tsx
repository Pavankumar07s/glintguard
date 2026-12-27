import { Redirect, useIsFocused } from 'expo-router';

import { db, usePlaces } from '../data';
import { COMMON, PLACES } from '../data/copy';
import { PanelHeader, RippleDots, ScanButton } from '../parts';
import { PanelScreen, TopBar, usePanels } from '../shell';
import { InSpace, Loading, Notice } from './common';
import { links, openCamera, up } from './links';
import { lastRoom } from './lists';

type Panels = { scan: undefined };

/** /r3/home: the room that was scanned last, or 010 as long as nothing was. */
export function HomeScreen() {
  const inFront = useIsFocused();
  const { state, places } = usePlaces();
  const nav = usePanels<Panels>(state === 'ready' ? 'scan' : null);
  const last = state === 'ready' ? lastRoom(places) : null;
  // In the place of this page, so that back goes room, place, places, and out
  if (last && inFront) return <Redirect href={links.room(last.placeId, last.roomId)} />;
  const sub = state === 'ready' ? (places.length === 0 ? PLACES.none : PLACES.count(places.length)) : undefined;
  return (
    <PanelScreen<Panels>
      nav={nav}
      top={<TopBar title={PLACES.title} sub={sub} onBack={up.toPlaces} />}
      stage={(space) => (
        <InSpace space={space}>
          {state === 'failed' ? <Notice title={PLACES.failed} actions={[{ label: COMMON.tryAgain, onPress: () => void db.open() }]} />
            : state === 'ready' && !last ? <RippleDots width={space.width} running={inFront} /> : <Loading />}
        </InSpace>
      )}
      panels={{
        scan: {
          label: PLACES.newScan, padBottom: 0,
          render: () => <PanelHeader title={PLACES.newScan} sub={PLACES.newScanSub} right={<ScanButton onPress={() => openCamera()} />} />,
        },
      }}
      onBack={up.toPlaces}
    />
  );
}
