const { withGradleProperties } = require('expo/config-plugins');

/**
 * Gradle properties that must survive `expo prebuild` (android/ is generated).
 *
 * android.enableResourceOptimizations=false: aapt2 9.2.1 crashes (segfault) while shortening the resource paths of this
 * app. The Gradle plugin ignores the crash and writes an APK without its manifest, which can't be installed. The step
 * only saves about 0.2 MB. Found 2026-12-27.
 */
module.exports = (config) =>
  withGradleProperties(config, (c) => {
    const set = { 'android.enableResourceOptimizations': 'false' };
    c.modResults = c.modResults.filter((p) => p.type !== 'property' || !(p.key in set));
    for (const [key, value] of Object.entries(set)) c.modResults.push({ type: 'property', key, value });
    return c;
  });
