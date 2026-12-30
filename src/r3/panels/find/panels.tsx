import type { PanelDefs, PanelNav } from '../../shell';
import { safetyPanels, type SafetyPanels } from '../safety';
import { FindPanel, type PanelMenu } from './FindPanel';

export type FindPanels = { find: { findId: string } } & SafetyPanels;

/** What these panels need of the page's own usePanels(). */
export type FindPanelsNav = Pick<PanelNav<FindPanels>, 'open' | 'back' | 'closeAll'>;

/**
 * `readOnly`: an earlier stay. Its finds can be looked at, not changed (docs/03-screens.md, 22). `onMenu`: draw this menu in
 * the `menu` of the PanelScreen.
 */
export function findPanels({ placeId, nav, readOnly, onMenu, low = false }: {
  placeId: string; nav: FindPanelsNav; readOnly: boolean; onMenu: (menu: PanelMenu) => void;
  /** Three heights, and it opens at the lowest: its name and its tiles, so that the picture has the space. */
  low?: boolean;
}): PanelDefs<FindPanels> {
  return {
    find: {
      label: 'Find', heights: low ? 'tiles' : 'fit',
      opens: readOnly ? 1 : 0, // of an earlier stay the photos are what there is, and hardly a tile
      render: ({ findId }) => (
        <FindPanel
          placeId={placeId} findId={findId} readOnly={readOnly} onClose={() => void nav.back()} onDecided={nav.closeAll} onMenu={onMenu}
          onSafe={() => nav.open('safe', { findId })} onSteps={() => nav.open('steps', { findId })}
          onCorrect={(why) => nav.open('correct', { findId, why })}
        />
      ),
    },
    ...safetyPanels({ placeId, nav, onMenu }),
  };
}
