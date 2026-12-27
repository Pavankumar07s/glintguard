// Which emergency number to offer. Pure: Node runs it directly (tools/r3-find.test.mjs).
import type { Country } from '../../data/copy';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { ANY_COUNTRY_NUMBER, CALL, COUNTRIES, guessCountry } from '../../data/copy.ts';

/** settings.country for "Another country" (ISO keeps ZZ for this kind of use). */
export const OTHER_COUNTRY = 'ZZ';

export type Emergency = {
  number: string;
  /** null = not one of ours: no country's name is shown */
  country: Country | null;
};

/** What the user chose, else a guess from the network or the SIM. Never from GPS. */
export function emergencyOf(chosen: string | null, networkCountry: string, simCountry: string): Emergency {
  const country = chosen === OTHER_COUNTRY ? null : (COUNTRIES.find((c: Country) => c.code === chosen) ?? guessCountry(networkCountry, simCountry));
  return { country, number: country?.number ?? ANY_COUNTRY_NUMBER };
}

/** The choices of the Country row. */
export function countryChoices(now: Emergency): { code: string; name: string; number: string; on: boolean }[] {
  return [
    ...COUNTRIES.map((c: Country) => ({ code: c.code, name: c.name, number: c.number, on: now.country?.code === c.code })),
    { code: OTHER_COUNTRY, name: CALL.otherCountry, number: ANY_COUNTRY_NUMBER, on: now.country === null },
  ];
}

/** "What to do now": the first step that isn't ticked, 1 to 5. Null = all are. */
export function currentStep(steps: readonly boolean[]): number | null {
  const i = steps.indexOf(false);
  return i < 0 ? null : i + 1;
}
