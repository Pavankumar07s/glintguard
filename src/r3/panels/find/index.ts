/**
 * A find, and everything that is done about it. Import from '@/r3/panels/find'.
 *
 *   openFind(placeId, findId)          show it, from anywhere
 *
 * The page of a room takes all panels of this folder at once, so new ones need no change there:
 *
 *   type Panels = { room: undefined; ... } & FindPanels;
 *   const nav = usePanels<Panels>('room');
 *   useFindOpener(placeId, (id) => finds.some((f) => f.id === id), (findId) => nav.open('find', { findId }));
 *   const [choice, setChoice] = useState<PanelMenu | null>(null);
 *   <PanelScreen<Panels> nav={nav} panels={{ room: ..., ...findPanels({ placeId, nav, readOnly, onMenu: setChoice }) }} menu={
 *     <Menu anchor={choice?.anchor ?? null} items={choice?.items ?? []} label={choice?.label} onClose={() => setChoice(null)} />} />
 *
 * With them come the panels of '../safety': "Are you safe right now?" and everything after it.
 *
 * To add a panel: name it in FindPanels (with the names of PANEL_PARENTS and SERIOUS_PANELS where one fits, and `findId` in
 * its params, so the room keeps showing the find) and give it a definition in findPanels.
 */
export { openFind, useFindOpener } from './opener';
export { findPanels, type FindPanels, type FindPanelsNav } from './panels';
export { FindPanel, type FindPanelProps, type PanelMenu } from './FindPanel';
export { AiLine } from './AiLine';
export { type AiNote, aiNote } from './about';
