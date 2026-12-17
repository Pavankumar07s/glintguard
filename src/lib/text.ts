import type { Spot } from '@glint';

export const bandLabel: Record<Spot['band'], string> = {
  look_closer: 'Look closer',
  uncertain: 'Uncertain, rescan',
  ordinary: 'Probably ordinary',
};

export function headline(flagged: number, uncertain: number) {
  if (flagged > 0) return `${flagged} spot${flagged > 1 ? 's' : ''} worth a closer look`;
  if (uncertain > 0) return `${uncertain} uncertain spot${uncertain > 1 ? 's' : ''}: rescan from a new angle`;
  return 'Nothing flagged on this object';
}
