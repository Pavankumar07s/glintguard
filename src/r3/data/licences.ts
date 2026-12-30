// The licences of what others made, for one page. The file is made by tools/licences.mjs and is large, so it is read when that
// page is opened and not when the app starts: `require` inside the function, never an import at the top.
import type { LICENCES } from './copyLegal';

export type LicenceGroup = keyof typeof LICENCES.groups;
export type LicencePart = { group: LicenceGroup; name: string; version: string; licence: string; /** numbers of its texts */ docs: number[] };
type File = { /** paragraphs */ texts: string[]; /** a text = the numbers of its paragraphs */ docs: number[][]; parts: LicencePart[] };

const read = (): File => require('./licences.generated.json') as File;

/** In the order of the file: by group, then by name. */
export function licenceGroups(): { key: LicenceGroup; data: LicencePart[] }[] {
  const out: { key: LicenceGroup; data: LicencePart[] }[] = [];
  for (const p of read().parts) {
    const last = out.at(-1);
    if (last?.key === p.group) last.data.push(p);
    else out.push({ key: p.group, data: [p] });
  }
  return out;
}

/** Its texts, a paragraph each, so that a list draws only what is on the screen. */
export function licenceText(part: LicencePart): string[] {
  const { texts, docs } = read();
  return part.docs.flatMap((d) => docs[d].map((t) => texts[t]));
}
