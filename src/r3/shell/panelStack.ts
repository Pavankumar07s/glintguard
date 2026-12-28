// Which panel is open over a screen, and what back does (handoff docs/08-behaviour.md, "Panel and back"). Pure: Node runs
// it directly (tools/r3-shell.test.mjs). The hook and the drawing are in PanelScreen.tsx.

export type Entry = { id: string; params: unknown };
/** `base` is the panel that is always there (a room, a place); null on screens where no panel is open at first. */
export type PanelStack = { base: string | null; over: readonly Entry[] };

/**
 * Panels with a fixed parent: back goes there, also when they were opened from somewhere else. Everything not in this list
 * goes back to where it was opened from. A panel and its parent take the same params.
 */
export const PANEL_PARENTS: Readonly<Record<string, string>> = {
  permissions: 'settings', data: 'settings', help: 'settings', plus: 'settings', ai: 'settings',
  privacyPage: 'settings', terms: 'settings', beforeScan: 'help',
  privacy: 'data', deleteAll: 'data', backup: 'data', restore: 'data', exportAll: 'data',
  cantFind: 'help', falseAlarms: 'help', howWell: 'help', foundCamera: 'help',
  leaveFirst: 'safe',
  steps: 'find', // also when it came after "Are you safe right now?", which is answered then
  tell: 'steps',
  policeRef: 'steps',
};

/** Screens 64 to 74: nothing bounces. */
export const SERIOUS_PANELS: ReadonlySet<string> = new Set(['safe', 'leaveFirst', 'steps', 'policeRef', 'call', 'tell', 'correct', 'report', 'who']);

export const topOf = (s: PanelStack): Entry | null => s.over.at(-1) ?? (s.base === null ? null : { id: s.base, params: undefined });

/** Opening what is already open shows the new content there; opening something further down goes back to it. */
export function openPanel(s: PanelStack, id: string, params?: unknown): PanelStack {
  if (id === s.base) return closeAll(s);
  const at = s.over.findIndex((e) => e.id === id);
  return { ...s, over: [...(at < 0 ? s.over : s.over.slice(0, at)), { id, params }] };
}

/** One step back. The same stack = there was nothing to close. */
export function backPanel(s: PanelStack): PanelStack {
  const top = s.over.at(-1);
  if (!top) return s;
  const under = s.over.slice(0, -1);
  const parent = PANEL_PARENTS[top.id];
  if (!parent || parent === s.base) return { ...s, over: parent ? [] : under };
  const at = under.findIndex((e) => e.id === parent);
  return { ...s, over: at < 0 ? [...under, { id: parent, params: top.params }] : under.slice(0, at + 1) };
}

export const closeAll = (s: PanelStack): PanelStack => (s.over.length === 0 ? s : { ...s, over: [] });

/** Name of the content for the Panel part: another find is other content, so it swaps too. */
export const contentId = (e: Entry): string => (e.params === undefined ? e.id : `${e.id}:${JSON.stringify(e.params)}`);

export type PanelStore = {
  get(): PanelStack;
  subscribe(fn: () => void): () => void;
  open(id: string, params?: unknown): void;
  /** false = no panel was closed */
  back(): boolean;
  closeAll(): void;
  setBase(base: string | null): void;
};

export function createPanels(base: string | null): PanelStore {
  let s: PanelStack = { base, over: [] };
  const listeners = new Set<() => void>();
  const put = (next: PanelStack) => {
    if (next === s) return false;
    s = next;
    [...listeners].forEach((l) => l());
    return true;
  };
  return {
    get: () => s,
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    open: (id, params) => { put(openPanel(s, id, params)); },
    back: () => put(backPanel(s)),
    closeAll: () => { put(closeAll(s)); },
    setBase: (b) => { if (b !== s.base) put({ ...s, base: b }); },
  };
}
