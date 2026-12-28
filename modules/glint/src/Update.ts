import { type NativeModule, requireOptionalNativeModule } from 'expo';

/** The new version that update.json names, after src/r3/update/rules.ts has read it. */
export type UpdateOffer = {
  versionCode: number; versionName: string; minSdk: number;
  /** https, a file of a release of this repository */
  apk: string; size: number; sha256: string;
  /** up to 4 short lines */
  notes: readonly string[];
};

export type UpdateStatus = {
  /** test: another package name. notSetUp: no release certificate is in this build. Both never look, download or install. */
  kind: 'release' | 'test' | 'notSetUp';
  package: string; versionCode: number; versionName: string; sdk: number;
  /** checked by Android: not the sign-in page of a Wi-Fi */
  online: boolean;
  metered: boolean;
  /** "Install unknown apps" is on for this app */
  allowed: boolean;
  /** Android may install it without a question */
  quiet: boolean;
  /** an AI model is being downloaded */
  modelDownload: boolean;
  /** the sha256 of the version that is being downloaded, also after a reload of the pages */
  downloading: string | null;
  bytes: number;
};

export type UpdateEvent =
  | { state: 'downloading' | 'checking'; bytes: number; total: number }
  /** asking: Android's own question is open, and one of the others follows. On success nothing comes: Android closes and replaces the app */
  | { state: 'install'; result: 'asking' | 'cancelled' | 'blocked' | 'space' | 'refused' };

/** E_UPDATE_*: see problemOf in src/r3/update/rules.ts */
declare class GlintUpdateModule extends NativeModule<{ onUpdate: (e: UpdateEvent) => void }> {
  status(): UpdateStatus;
  /** what update.json says, unread. null = there is none */
  look(): Promise<string | null>;
  have(offer: UpdateOffer): { ready: boolean; bytes: number };
  /** deletes the files of every other version */
  tidy(keep: UpdateOffer | null): Promise<void>;
  /** resolves when the file is here and was checked. A second call for the same version waits for the first */
  download(offer: UpdateOffer, wifiOnly: boolean): Promise<void>;
  /** the running download rejects with E_UPDATE_STOPPED; the next one goes on from there */
  stop(): void;
  /** Android's page for exactly this permission of this app */
  openSetting(): boolean;
  /** resolves when Android has the file; what comes of it is an event */
  install(offer: UpdateOffer): Promise<void>;
  /** install when the app has been away for 10 minutes. Coming to the front takes it back */
  arm(offer: UpdateOffer): boolean;
}

/** UpdateModule.kt. Null on a build without it. */
const Update = requireOptionalNativeModule<GlintUpdateModule>('GlintUpdate');
export default Update;
