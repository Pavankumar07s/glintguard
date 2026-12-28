/**
 * Settings and everything under it (084 to 095), for any page that stands on PanelScreen:
 *
 *   type Panels = { room: undefined } & SettingsPanels;
 *   const [choice, setChoice] = useState<PanelMenu | null>(null);
 *   <PanelScreen<Panels>
 *     top={<TopBar ... onSettings={() => nav.open('settings')} />}
 *     panels={{ room: ..., ...settingsPanels({ nav, onMenu: setChoice }) }}
 *     menu={<Menu anchor={choice?.anchor ?? null} items={choice?.items ?? []} label={choice?.label} onClose={() => setChoice(null)} />}
 *   />
 *
 * On a page that also has findPanels, both bring the same `call` panel. The photos are a page of their own: links.photos.
 */
export { settingsPanels, type SettingsPanels } from './panels';
export { sayFailed } from './jobs';
export { type DepthModel, useDepthModel } from './useDepthModel';
export { leftOf } from './states';
