/**
 * The frame every Round 3 screen stands on. Import from '@/r3/shell'.
 *
 * A room or place screen:
 *
 *   type Panels = { room: undefined; find: { findId: string }; safe: { findId: string } };
 *
 *   const { state, stage } = useStage(placeId, roomId);   // loading | ready | missing | damaged | newer
 *   const nav = usePanels<Panels>('room');                 // 'room' is always there; null = no panel at first
 *   const [layer, setLayer] = useState<Layer>('room');
 *   const find = nav.current?.id === 'find' ? nav.current.params.findId : null;
 *
 *   <PanelScreen<Panels>
 *     nav={nav}
 *     top={<TopBar title={place.name} sub={layer === 'checked' ? SHELL.checkedNote : unit} onBack={goUp} onSettings={openSettings} />}
 *     stage={(space) => (
 *       <RoomStage stage={stage} space={space} selectedId={find} onMarker={(findId) => nav.open('find', { findId })} layer={layer} onLayer={setLayer} />
 *     )}
 *     panels={{
 *       room: { label: room.name, heights: 'room', render: () => <RoomPanel ... /> },
 *       find: { label: 'Find', render: ({ findId }) => <FindPanel findId={findId} onClose={nav.back} ... /> },
 *       safe: { label: SAFE.title, render: ... },          // serious by itself: see SERIOUS_PANELS
 *     }}
 *     menu={<Menu ... />}
 *   />
 *
 * A room's own page also gives RoomStage `inside` (RoomScreen does): then a sharp picture is stood in, with the strip, the zoom steps
 * and "Look around", and PanelScreen gets `bare` while only the picture is shown. Everywhere else the room is seen from above.
 *
 * Panels: use the names in PANEL_PARENTS where one fits, then back goes where docs/08 says. nav.open puts a panel on top,
 * nav.back goes one step back, nav.closeAll goes to the base. There is one Panel; its content swaps by itself.
 *
 * Back: PanelScreen closes panels. For anything else that back must close first, useBack(layer, active, onBack), with the
 * layer from BACK_ORDER: a scan uses useBack('scan', true, () => send({ type: 'back' })). It only listens while its screen
 * is in front.
 *
 * Words over the camera: const captions = useCaptions(); captions.say(text, about, { quiet }) for the `say` effect of the scan
 * machine; <Caption line={captions.line} style={...} />. It respects "Say finds out loud" and shows the words either way.
 *
 * Camera permission: const camera = usePermission('camera'); call camera.ask() when a scan starts, never on mount;
 * 'blocked' = show CAMERA.offTitle with camera.openSettings(). It turns 'granted' by itself when the user comes back.
 *
 * Room pictures: after a sweep with `picture: true`, call db.linkRoomPicture(placeId, roomId, result.pictureId, { scanId, spotKey,
 * heading: headingOf(result.startBearing, result.epoch) }, result.thumb). The thumb is the small picture in lists. Without `from` no find can be marked on it. Delete a picture you
 * don't link with Glint.vaultDelete(id).
 */
export { TopBar, type TopBarProps } from './TopBar';
export { type Layer, LayerSwitch } from './LayerSwitch';
export { type RoomInside, RoomStage, type RoomStageProps, useStage } from './RoomStage';
export { type Bare, CACHE, FLOOR_LAP, floorLine, floorOn, NO_WORK, type RoomWork, sameWork, SHARP, sharpOn, SPHERE, sphereOn } from './roomLook';
export { FlatMap } from './FlatMap';
export { type MapSpot, placeInRoom, type StageData, type StageMarker, stageOf, replayStage, type StageSpace } from './stage';
export { type PanelDef, type PanelDefs, type PanelInFront, type PanelMap, type PanelNav, PanelScreen, usePanels } from './PanelScreen';
export { PANEL_PARENTS, SERIOUS_PANELS } from './panelStack';
export { BACK_ORDER, type BackLayer } from './backOrder';
export { useBack } from './useBack';
export { useInFront } from './useInFront';
export { Caption, type Captions, type Line, useCaptions } from './Caption';
export { type Permission, usePermission } from './usePermission';
export type { PermissionStatus } from './permission';
export { ToggleRow } from './ToggleRow';
export { PaneContext, usePane, usePaneWidths } from './pane';
export { ObjectFrame } from './ObjectFrame';
export { startStore } from './start';
