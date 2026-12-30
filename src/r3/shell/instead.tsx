import { type Href, Redirect } from 'expo-router';
import { type ComponentType, useState } from 'react';

import { settings } from '@/lib/settings';

/**
 * For the pages of the Round 2 app that blink, or that ask the Wi-Fi: while Round 3 is on, an old link (glintguard://scan) or an old
 * button opens the Round 3 page for the same thing, which says first what will happen. With Round 3 off the old page is as it was.
 */
export function instead(Old: ComponentType, href: Href) {
  return function Route() {
    const [round3] = useState(() => settings.get().round3);
    return round3 ? <Redirect href={href} /> : <Old />;
  };
}
