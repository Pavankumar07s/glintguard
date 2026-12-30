// A link from the note, the tile or a widget that comes while the lock page stands where the pages will be. Pure.

/** "glintguard://r3/camera?a=1" is "/r3/camera?a=1". Null = not a page. */
export function pageOf(url: string): string | null {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/\/?(.*)$/.exec(url);
  const path = m?.[1].replace(/^\/+/, '') ?? '';
  return path === '' ? null : `/${path}`;
}
