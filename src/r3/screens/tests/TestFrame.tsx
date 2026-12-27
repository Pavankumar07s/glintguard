import { router } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { CAMERA, COMMON, TESTS } from '../../data/copy';
import { db, usePlace } from '../../data';
import { Spinner, Txt } from '../../parts';
import { createTarget } from '../../scan/target';
import type { CameraLink } from '../../scan/useCamera';
import { type Permission, PanelScreen, type StageSpace, TopBar, usePanels } from '../../shell';
import { K } from '../../tokens';
import { InSpace, Notice, useSaveError } from '../common';
import { links, type TestParams } from '../links';

type Panels = { [name: string]: undefined };
export const leaveTest = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** The room a test belongs to. None was chosen: one is made once there is a result, as in the camera. */
export function useTestTarget({ placeId, roomId }: TestParams) {
  usePlace(placeId ?? null); // read before the result comes
  const [target] = useState(() => createTarget(db, { placeId: placeId ?? null, roomId: roomId ?? null, kind: 'bedroom' }));
  return target;
}

/**
 * The page of an experimental test: the camera picture, and one panel whose content is `step`. The camera must stay in place
 * from the first step to the answer, so it is always `camera`.
 */
export function TestFrame({ title, permission, link, camera, step, steps, panel, onBack }: {
  title: string; permission: Permission; link: CameraLink; camera: (space: StageSpace) => ReactNode; step: string;
  /** every step there is */
  steps: readonly string[];
  panel: ReactNode; onBack: () => void;
}) {
  const nav = usePanels<Panels>(step);
  useSaveError();
  const { status, ask } = permission;
  useEffect(() => {
    if (status === 'ask') void ask();
  }, [ask, status]);
  const off = status === 'refused' || status === 'blocked';
  return (
    <PanelScreen<Panels>
      nav={nav}
      top={<TopBar title={title} sub={TESTS.experimental} subColor={K.amberText} onBack={onBack} backTo={COMMON.back} />}
      stage={(space) => (status === 'granted' ? (
        <>
          {camera(space)}
          {link.status === 'lost' ? (
            <InSpace space={space}><Notice title={CAMERA.lostTitle} text={CAMERA.lostText} actions={[{ label: CAMERA.restart, onPress: link.restart }]} /></InSpace>
          ) : null}
        </>
      ) : (
        <InSpace space={space}>
          {off ? (
            <Notice
              title={CAMERA.offTitle} text={CAMERA.offText}
              actions={[status === 'blocked' ? { label: COMMON.openSettings, onPress: permission.openSettings } : { label: COMMON.tryAgain, onPress: () => void ask() }]}
            />
          ) : <Spinner />}
        </InSpace>
      ))}
      panels={Object.fromEntries(steps.map((s) => [s, { label: title, render: () => panel }]))}
      onBack={onBack}
    />
  );
}

/** Numbered lines: what to do, in order. */
export function Steps({ items }: { items: readonly string[] }) {
  return (
    <View style={styles.steps}>
      {items.map((text, i) => (
        <View key={text} accessible accessibilityLabel={`${i + 1}. ${text}`} style={styles.step}>
          <Txt t="step" color={K.mint} style={styles.number}>{i + 1}</Txt>
          <Txt t="detail" style={styles.stepText}>{text}</Txt>
        </View>
      ))}
    </View>
  );
}

export const Warning = () => <Txt t="detail" color={K.amberText}>{TESTS.warning}</Txt>;

/** The older texts are typed with straight apostrophes. */
export const curly = (s: string) => s.replace(/'/g, '’');

const styles = StyleSheet.create({
  steps: { gap: 8 },
  step: { flexDirection: 'row', gap: 12 },
  number: { minWidth: 14 },
  stepText: { flex: 1 },
});
