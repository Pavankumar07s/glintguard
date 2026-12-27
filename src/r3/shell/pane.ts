import { createContext, useContext } from 'react';

import { useTextScale } from '../parts/Txt';
import { paneWidths } from './stage';

/**
 * Where a page stands (104). 'single': it has the window. In a wide window the places are the 'list' on the left, and the page
 * that was opened is the 'detail' on the right.
 */
export type Pane = 'single' | 'list' | 'detail';
export const PaneContext = createContext<Pane>('single');
export const usePane = () => useContext(PaneContext);

export const usePaneWidths = (width: number) => paneWidths(width, useTextScale());
