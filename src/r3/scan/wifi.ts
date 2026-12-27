// Wi-Fi mode (081 to 083): who answers on this network. A name is only ever a hint, never a find, and an empty list means
// nothing. No React: Node tests it (tools/r3-other.test.mjs).
import type { NetDevice, NetProgress, NetworkScanResult } from '@glint';

import type { Db } from '../data/db';
import type { FxName } from '../tokens';
import type { TargetStore } from './target';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { WIFI } from '../data/copy.ts';

export type Hint = { ip: string; name: string; why: string };
export type WifiAnswer = {
  /** the real number of devices that answered, the router too */
  answered: number;
  hints: Hint[];
  /** at most the router answered: guest networks often hide devices from each other */
  isolated: boolean;
  /** false = the count could not be kept */
  saved: boolean;
};
export type WifiState = {
  /** off: Android hasn't allowed it. noNetwork: not on a Wi-Fi. failed: it broke off */
  phase: 'idle' | 'running' | 'done' | 'off' | 'noNetwork' | 'failed';
  /** only what the phone reports; `part` 0..1 only while addresses are counted */
  step: NetProgress['step'];
  part: number | null;
  answer: WifiAnswer | null;
};

export type WifiDeps = {
  db: Db;
  target: TargetStore;
  scan: (progress: (p: NetProgress) => void) => Promise<NetworkScanResult>;
  /** stops the scan that is running */
  cancel: () => void;
  fx: (name: FxName, about: 'find' | 'other') => void;
};

/** Said about itself (its page or its description), or how it answered: those are not the same thing. */
const NAMED = /^(Web page mentions|Describes itself)/;
export const hintsOf = (devices: readonly NetDevice[]): Hint[] => devices.filter((d) => d.category === 'review').map((d) => ({
  ip: d.ip, name: d.name, why: d.reasons.some((r) => NAMED.test(r)) ? WIFI.named : WIFI.acts,
}));

export type WifiCheck = ReturnType<typeof createWifi>;

export function createWifi(deps: WifiDeps) {
  const { db, target } = deps;
  let s: WifiState = { phase: 'idle', step: 'discover', part: null, answer: null };
  const listeners = new Set<() => void>();
  let over = false;
  let turn = 0;
  function put(patch: Partial<WifiState>) {
    s = { ...s, ...patch };
    if (!over) [...listeners].forEach((l) => l());
  }

  function store(a: Omit<WifiAnswer, 'saved'>): boolean {
    const t = db.getPlaces().state === 'ready' ? target.ensure() : null;
    return t !== null && db.addCheck(t.placeId, { kind: 'wifi', roomId: null, answered: a.answered, hints: a.hints.length, isolated: a.isolated }) !== null;
  }

  return {
    get: () => s,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async start() {
      if (s.phase === 'running') return;
      const mine = ++turn;
      put({ phase: 'running', step: 'discover', part: null, answer: null });
      let r: NetworkScanResult | null = null;
      try {
        r = await deps.scan((p) => {
          if (mine === turn) put({ step: p.step, part: p.step === 'sweep' && p.total ? (p.done ?? 0) / p.total : null });
        });
      } catch {
        // said below
      }
      if (mine !== turn || over) return;
      if (!r || !r.ok) {
        deps.fx('no', 'other');
        // The native side gives this one reason; everything else breaks off
        return put({ phase: r ? 'noNetwork' : 'failed', part: null });
      }
      const found = { answered: r.devices.length, hints: hintsOf(r.devices), isolated: r.isolated };
      const answer = { ...found, saved: store(found) };
      deps.fx('done', 'other');
      put({ phase: 'done', part: null, answer });
    },
    /** Android said no. */
    refused() {
      turn++;
      put({ phase: 'off', part: null });
    },
    /** Allowed since, or another try: from the start. */
    reset() {
      if (s.phase !== 'running') put({ phase: 'idle', answer: null });
    },
    stop() {
      if (s.phase !== 'running') return;
      turn++;
      deps.cancel();
      put({ phase: 'idle', part: null });
    },
    dispose() {
      if (s.phase === 'running') deps.cancel();
      over = true;
      turn++;
      listeners.clear();
    },
  };
}

export function wifiPill(s: WifiState): { text: string; warn: boolean } {
  switch (s.phase) {
    case 'running': return { text: { discover: WIFI.asking, sweep: WIFI.sweeping, probe: WIFI.reading }[s.step], warn: false };
    case 'done': return { text: WIFI.answered(s.answer?.answered ?? 0), warn: false };
    case 'off': return { text: WIFI.off, warn: false };
    case 'noNetwork': return { text: WIFI.noNetwork, warn: false };
    case 'failed': return { text: WIFI.failed, warn: true };
    default: return { text: WIFI.ready, warn: false };
  }
}

/** The line under the cards. The limits are always said. */
export function wifiNote(s: WifiState): string {
  if (s.phase === 'off') return WIFI.without;
  if (s.phase === 'done' && s.answer?.isolated) return `${WIFI.hidden} ${WIFI.many}`;
  return WIFI.many;
}
