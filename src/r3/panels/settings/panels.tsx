import { STEPS } from '../../data/copy';
import { LEGAL, LIGHT, PRIVACY_PAGE, TERMS_PAGE } from '../../data/copyLegal';
import { DATA, HELP, PRIVACY, SETTINGS, WIPE } from '../../data/copySettings';
import { up } from '../../screens/links';
import type { PanelDefs, PanelNav } from '../../shell';
import type { PanelMenu } from '../find/FindPanel';
import { CallPanel } from '../safety/SafetyPanels';
import { AiPanel, Room3dPanel } from './AiPanel';
import { BackupPanel, RestorePanel } from './BackupPanels';
import { DataPanel, ExportPanel, LegalPanel, PrivacyPanel, WipePanel } from './DataPanels';
import { BeforeScanPanel, CantFindPanel, FalseAlarmsPanel, FoundCameraPanel, HelpPanel, HowWellPanel } from './HelpPanels';
import { deleteEverything } from './jobs';
import { PermissionsPanel } from './PermissionsPanel';
import { PlusPanel } from './PlusPanel';
import { SettingsPanel } from './SettingsPanel';
import { UpdatesPanel } from './UpdatesPanel';

/** The names are those of PANEL_PARENTS, so back goes where docs/08 says. `call` is the one of safetyPanels. */
export type SettingsPanels = {
  settings: undefined;
  permissions: undefined; data: undefined; help: undefined; ai: undefined; room3d: undefined; updates: undefined; plus: undefined;
  backup: undefined; restore: undefined; exportAll: undefined; privacy: undefined; deleteAll: undefined;
  privacyPage: undefined; terms: undefined;
  beforeScan: undefined; cantFind: undefined; falseAlarms: undefined; howWell: undefined; foundCamera: undefined;
  call: { findId?: string; noDialler?: boolean };
};
type Nav = Pick<PanelNav<SettingsPanels>, 'open' | 'back' | 'closeAll'>;

/** 084 to 095. `dim`: the page behind is a list, not a room. `here`: the room behind, when something can be added to it. */
export function settingsPanels({ nav, onMenu, dim, here }: {
  nav: Nav; onMenu: (menu: PanelMenu) => void; dim?: boolean; here?: { placeId: string; roomId: string };
}): PanelDefs<SettingsPanels> {
  const back = () => void nav.back();
  return {
    settings: { label: SETTINGS.title, dim, render: () => <SettingsPanel onPage={(page) => nav.open(page)} onMenu={onMenu} onClose={back} /> },
    permissions: { label: SETTINGS.permissions, dim, render: () => <PermissionsPanel onBack={back} /> },
    data: { label: SETTINGS.data, dim, render: () => <DataPanel onPage={(page) => nav.open(page)} onMenu={onMenu} onBack={back} /> },
    help: { label: SETTINGS.help, dim, render: () => <HelpPanel here={here} onPage={(page) => (page === 'call' ? nav.open('call', {}) : nav.open(page))} onBack={back} /> },
    ai: { label: SETTINGS.ai, dim, render: () => <AiPanel onMenu={onMenu} onBack={back} /> },
    room3d: { label: SETTINGS.room3d, dim, render: () => <Room3dPanel onBack={back} /> },
    updates: { label: SETTINGS.updates, dim, render: () => <UpdatesPanel onBack={back} /> },
    plus: { label: SETTINGS.plus, dim, render: () => <PlusPanel onBack={back} /> },
    backup: { label: DATA.backup, dim, render: () => <BackupPanel onBack={back} /> },
    restore: { label: DATA.restore, dim, render: () => <RestorePanel onBack={back} onDone={nav.closeAll} /> },
    exportAll: { label: DATA.exportAll, dim, render: () => <ExportPanel onBack={back} /> },
    privacy: { label: PRIVACY.title, dim, render: () => <PrivacyPanel onWhole={() => nav.open('privacyPage')} onBack={back} /> },
    privacyPage: { label: LEGAL.privacy, dim, render: () => <LegalPanel title={LEGAL.privacy} list={PRIVACY_PAGE} onBack={back} /> },
    terms: { label: LEGAL.terms, dim, render: () => <LegalPanel title={LEGAL.terms} list={TERMS_PAGE} onBack={back} /> },
    deleteAll: {
      label: WIPE.title, dim,
      render: () => (
        <WipePanel
          onKeep={back}
          onDelete={() => {
            nav.closeAll();
            up.toPlaces(); // the room or place of this page is about to go
            void deleteEverything();
          }}
        />
      ),
    },
    beforeScan: { label: LIGHT.title, dim, render: () => <BeforeScanPanel onBack={back} /> },
    cantFind: { label: HELP.cantFind, dim, render: () => <CantFindPanel onBack={back} /> },
    falseAlarms: { label: HELP.falseAlarms, dim, render: () => <FalseAlarmsPanel onBack={back} /> },
    howWell: { label: HELP.howWell, dim, render: () => <HowWellPanel onBack={back} /> },
    foundCamera: { label: HELP.foundCamera, dim, render: () => <FoundCameraPanel onNoDialler={() => nav.open('call', { noDialler: true })} onBack={back} /> },
    call: { label: STEPS.list[2].title, dim, render: ({ noDialler }) => <CallPanel noDialler={noDialler === true} onMenu={onMenu} onNotNow={back} onClose={back} /> },
  };
}
