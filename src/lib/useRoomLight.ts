import { LightSensor } from 'expo-sensors';
import { useEffect, useState } from 'react';

import { feedback } from './feedback';
import { LIGHTS_ON_SAY, addSample, classifyLight, holdLatest, seedWindow, type LightLevel, type LuxSample } from './roomLight';

const SENSOR_INTERVAL_MS = 250;
/** how often the latest reading is repeated (the sensor itself only reports changes) */
const HOLD_TICK_MS = 250;
/** don't repeat the spoken warning more often than this */
const SAY_GAP_MS = 20000;

/**
 * Watches the ambient light sensor while [active] and returns 'bright' when the room lights are on.
 * Says the warning once each time the room turns bright. 'unknown' when the phone has no light sensor.
 */
/** Latest reading seen by any camera screen, shared so the next screen starts from it (see seedWindow). */
let lastReading: LuxSample | null = null;
/** When the warning was last spoken, shared so switching screens doesn't repeat it inside SAY_GAP_MS. */
let lastSaidAt = 0;

/** `say` false: the screen shows its own words (Round 3), so nothing is said here. */
export function useRoomLight(active: boolean, say = true): LightLevel {
  const [level, setLevel] = useState<LightLevel>('unknown');

  useEffect(() => {
    if (!active) return;
    let window: readonly LuxSample[] = seedWindow(lastReading, Date.now());
    let current: LightLevel = 'unknown';
    let sub: { remove: () => void } | null = null;
    let tick: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    const update = (nextWindow: readonly LuxSample[]) => {
      window = nextWindow;
      lastReading = window[window.length - 1] ?? lastReading;
      const next = classifyLight(current, window);
      if (next === current) return;
      if (say && next === 'bright' && Date.now() - lastSaidAt > SAY_GAP_MS) {
        lastSaidAt = Date.now();
        feedback.say(LIGHTS_ON_SAY);
      }
      current = next;
      setLevel(next);
    };

    LightSensor.isAvailableAsync()
      .then((ok) => {
        if (!ok || cancelled) return;
        LightSensor.setUpdateInterval(SENSOR_INTERVAL_MS);
        sub = LightSensor.addListener(({ illuminance }) => update(addSample(window, { t: Date.now(), lux: illuminance })));
        tick = setInterval(() => update(holdLatest(window, Date.now())), HOLD_TICK_MS);
      })
      .catch((e: unknown) => {
        // no sensor reading means no warning; the scan still works
        console.warn('Room light sensor unavailable', e);
      });

    return () => {
      cancelled = true;
      sub?.remove();
      if (tick) clearInterval(tick);
      setLevel('unknown');
    };
  }, [active, say]);

  return level;
}
