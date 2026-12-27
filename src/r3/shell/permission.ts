// Camera permission as a small state machine. Pure: Node runs it directly (tools/r3-shell.test.mjs).

/**
 * checking: not known yet, show nothing about it. ask: not allowed, and it can be asked. refused: said no once; asking again
 * is allowed. blocked: refused for good, only Android's settings can change it.
 */
export type PermissionStatus = 'checking' | 'ask' | 'refused' | 'blocked' | 'granted';

export type PermissionEvent =
  /** the app looked, without asking */
  | { type: 'checked'; granted: boolean }
  /** Android's dialog was answered, or was not shown because of an earlier answer */
  | { type: 'answered'; result: 'granted' | 'denied' | 'never_ask_again' };

export function nextPermission(s: PermissionStatus, e: PermissionEvent): PermissionStatus {
  if (e.type === 'answered') return e.result === 'granted' ? 'granted' : e.result === 'denied' ? 'refused' : 'blocked';
  if (e.granted) return 'granted';
  // A look can't tell "never asked" from "refused for good": what the last answer said still holds.
  return s === 'refused' || s === 'blocked' ? s : 'ask';
}
