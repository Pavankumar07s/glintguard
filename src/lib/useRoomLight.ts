import { LightSensor } from 'expo-sensors';
import { useEffect, useRef, useState } from 'react';

import { feedback } from './feedback';
import { addSample, classifyLight, type LightLevel, type LuxSample } from './roomLight';

const SENSOR_INTERVAL_MS = 250;
/** don't repeat the spoken warning more often than this */
const SAY_GAP_MS = 20000;
export const LIGHTS_ON_SAY = 'The room lights are on. Turn them off for better results.';

/**
 * Watches the ambient light sensor while [active] and returns 'bright' when the room lights are on.
 * Says the warning once each time the room turns bright. 'unknown' when the phone has no light sensor.
 */
export function useRoomLight(active: boolean): LightLevel {
  const [level, setLevel] = useState<LightLevel>('unknown');
  const lastSaid = useRef(0);

  useEffect(() => {
    if (!active) return;
    let window: readonly LuxSample[] = [];
    let current: LightLevel = 'unknown';
    let sub: { remove: () => void } | null = null;
    let cancelled = false;

    LightSensor.isAvailableAsync()
      .then((ok) => {
        if (!ok || cancelled) return;
        LightSensor.setUpdateInterval(SENSOR_INTERVAL_MS);
        sub = LightSensor.addListener(({ illuminance }) => {
          window = addSample(window, { t: Date.now(), lux: illuminance });
          const next = classifyLight(current, window);
          if (next === current) return;
          if (next === 'bright' && Date.now() - lastSaid.current > SAY_GAP_MS) {
            lastSaid.current = Date.now();
            feedback.say(LIGHTS_ON_SAY);
          }
          current = next;
          setLevel(next);
        });
      })
      .catch((e: unknown) => {
        // no sensor reading means no warning; the scan still works
        console.warn('Room light sensor unavailable', e);
      });

    return () => {
      cancelled = true;
      sub?.remove();
      setLevel('unknown');
    };
  }, [active]);

  return level;
}
