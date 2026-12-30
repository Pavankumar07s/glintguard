import { useState } from 'react';

import Glint from '@glint';
import { settings, useSettings } from '@/lib/settings';

import { countryChoices, type Emergency, emergencyOf } from './emergency';

/** The number to call, and the choice of country. Works without a network, a SIM or a permission. */
export function useEmergency(): { now: Emergency; choices: ReturnType<typeof countryChoices>; choose: (code: string) => void } {
  const { country } = useSettings();
  const [phone] = useState(() => {
    try {
      return Glint.deviceState();
    } catch {
      return { networkCountry: '', simCountry: '' };
    }
  });
  const now = emergencyOf(country, phone.networkCountry, phone.simCountry);
  return { now, choices: countryChoices(now), choose: (code) => settings.set({ country: code }) };
}

/** Opens the dialler with the number in it; the person presses call. False = there is none: show the number. */
export function dial(number: string): boolean {
  try {
    return Glint.openDialer(number);
  } catch {
    return false;
  }
}
