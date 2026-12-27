import { CORRECT, REPORT, SAFE, STEPS, TELL } from '../../data/copy';
import type { CloseWhy } from '../../data/types';
import type { PanelDefs, PanelNav } from '../../shell';
import type { PanelMenu } from '../find/FindPanel';
import { CallPanel, CorrectPanel, LeaveFirstPanel, PoliceRefPanel, SafePanel, StepsPanel, TellPanel } from './SafetyPanels';

type About = { findId: string };
/** `call` can also be opened without a find. The names are those of PANEL_PARENTS, so back goes where docs/08 says. */
export type SafetyPanels = {
  safe: About; leaveFirst: About; steps: About; policeRef: About; tell: About;
  call: { findId?: string; noDialler?: boolean };
  correct: About & { why: CloseWhy };
};
type Nav = Pick<PanelNav<SafetyPanels & { find: About }>, 'open' | 'back' | 'closeAll'>;

/** 064 to 069 and 072. */
export function safetyPanels({ placeId, nav, onMenu }: { placeId: string; nav: Nav; onMenu: (menu: PanelMenu) => void }): PanelDefs<SafetyPanels> {
  const back = () => void nav.back();
  return {
    safe: {
      label: SAFE.title,
      render: ({ findId }) => (
        <SafePanel
          placeId={placeId} findId={findId} onClose={back}
          onSafe={() => nav.open('steps', { findId })} onLeaving={() => nav.open('leaveFirst', { findId })}
        />
      ),
    },
    leaveFirst: {
      label: SAFE.go.title,
      render: ({ findId }) => (
        <LeaveFirstPanel onClose={back} onOut={() => nav.open('steps', { findId })} onNoDialler={() => nav.open('call', { findId, noDialler: true })} />
      ),
    },
    steps: {
      label: STEPS.title,
      render: ({ findId }) => (
        <StepsPanel
          placeId={placeId} findId={findId} onClose={back} onFinish={nav.closeAll}
          onCall={() => nav.open('call', { findId })} onTell={() => nav.open('tell', { findId })} onPoliceRef={() => nav.open('policeRef', { findId })}
        />
      ),
    },
    policeRef: { label: REPORT.policeRef, render: ({ findId }) => <PoliceRefPanel placeId={placeId} findId={findId} onBack={back} /> },
    call: { label: STEPS.list[2].title, render: ({ noDialler }) => <CallPanel noDialler={noDialler === true} onMenu={onMenu} onNotNow={back} onClose={back} /> },
    tell: { label: TELL.title, render: ({ findId }) => <TellPanel placeId={placeId} findId={findId} onDone={back} onBack={back} /> },
    correct: { label: CORRECT.title, render: ({ findId, why }) => <CorrectPanel placeId={placeId} findId={findId} why={why} onClose={back} /> },
  };
}
