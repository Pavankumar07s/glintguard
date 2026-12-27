const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

/**
 * Predictive back only from Android 16 on: the value comes from modules/glint/android/src/main/res/values(-v36)/gg_back.xml.
 *
 * With the switch on, Android 13 and later don't call Activity.onBackPressed() any more, and React Native 0.88 registers its
 * replacement only from Android 16 on. Between the two, back would close the app and BackHandler would hear nothing. So
 * `predictiveBackGestureEnabled` stays false in app.json, and this replaces the value that Expo writes for it: the actions of
 * app.json's plugins run after Expo's own (tools/r3-native.test.mjs checks that).
 */
module.exports = (config) =>
  withAndroidManifest(config, (c) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults).$['android:enableOnBackInvokedCallback'] = '@bool/gg_predictive_back';
    return c;
  });
