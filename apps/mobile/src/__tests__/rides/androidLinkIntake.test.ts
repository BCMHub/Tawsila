import { AndroidConfig, compileModsAsync, type ConfigPlugin } from '@expo/config-plugins';
import type { AndroidManifest, ManifestIntentFilter } from '@expo/config-plugins/build/android/Manifest';
import { beforeAll, expect, jest, test } from '@jest/globals';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import appJson from '../../../app.json';

const { Manifest, Scheme } = AndroidConfig;
const withDevClient = jest.requireActual<{ default: ConfigPlugin }>('expo-dev-client/app.plugin').default;
const mainName = '.MainActivity';
const relayName = 'com.designmasr.tawsila.links.RideLinkActivity';
const view = 'android.intent.action.VIEW';
const defaultCategory = 'android.intent.category.DEFAULT';
const browsable = 'android.intent.category.BROWSABLE';
const schemeKey = 'android:scheme';
const hostKey = 'android:host';

const viewCategories = `
  <action android:name="${view}" />
  <category android:name="${defaultCategory}" />
  <category android:name="${browsable}" />
`;

// Dev Client strips its scheme from verified filters. Test both a shared filter
// and a verified ride-only filter so the installed mod leaves the shared case intact.
const fixture = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET" />
  <application android:name=".MainApplication">
    <activity android:name="${mainName}" android:exported="true" android:launchMode="singleTask">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
      <intent-filter android:autoVerify="false">
        ${viewCategories}
        <data android:scheme="tawsila" />
        <data android:scheme="exp+tawsila" />
        <data android:host="r" />
        <data android:pathPrefix="/shared" />
        <data android:scheme="tawsila" android:host="ride" android:pathPattern="/ride/.*" />
        <data android:scheme="exp+tawsila" android:host="request" android:pathPrefix="/requests" />
      </intent-filter>
      <intent-filter android:autoVerify="true">
        ${viewCategories}
        <data android:scheme="tawsila" android:host="r" android:pathPrefix="/verified" />
      </intent-filter>
      <intent-filter>
        ${viewCategories}
        <data android:scheme="provider-callback" android:host="oauth" />
      </intent-filter>
    </activity>
  </application>
</manifest>`;

async function composeManifest(includeRelay: boolean): Promise<AndroidManifest> {
  const projectRoot = await mkdtemp(join(tmpdir(), 'tawsila-manifest-'));
  try {
    const manifestPath = join(projectRoot, 'android/app/src/main/AndroidManifest.xml');
    await mkdir(dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, fixture);

    const { name, slug, scheme } = appJson.expo;
    let config = withDevClient(Scheme.withScheme({ name, slug, scheme }));
    // Run the real Expo pipeline even when the relay plugin is absent in the red run.
    if (includeRelay && existsSync(join(__dirname, '../../../plugins/withRideLinkIntake.cjs'))) {
      const withRelay = jest.requireActual<ConfigPlugin>('../../../plugins/withRideLinkIntake.cjs');
      config = withRelay(config);
    }
    await compileModsAsync(config, { projectRoot, platforms: ['android'] });
    return await Manifest.readAndroidManifestAsync(manifestPath);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
}

function activities(manifest: AndroidManifest) {
  return Manifest.getMainApplicationOrThrow(manifest).activity ?? [];
}

function filtersFor(manifest: AndroidManifest, activityName: string) {
  return activities(manifest).find(activity => activity.$['android:name'] === activityName)?.['intent-filter'] ?? [];
}

function hasScheme(filter: ManifestIntentFilter, scheme: string) {
  return filter.data?.some(node => node.$[schemeKey] === scheme);
}

function eligibleReceivers(manifest: AndroidManifest, scheme: string) {
  return activities(manifest).filter(activity =>
    activity.$['android:exported'] === 'true' && activity['intent-filter']?.some(filter =>
      filter.action?.some(action => action.$['android:name'] === view) &&
      [defaultCategory, browsable].every(name => filter.category?.some(category => category.$['android:name'] === name)) &&
      hasScheme(filter, scheme)
    )
  ).map(activity => activity.$['android:name']);
}

let baseline: AndroidManifest;
let result: AndroidManifest;

beforeAll(async () => {
  [baseline, result] = await Promise.all([composeManifest(false), composeManifest(true)]);
});

test('registers exactly one eligible receiver for the ride scheme', () => {
  expect(eligibleReceivers(result, 'tawsila')).toEqual([relayName]);
});

test('declares the ride relay with the required activity attributes', () => {
  const relay = activities(result).find(activity => activity.$['android:name'] === relayName);
  expect(relay?.$).toEqual({
    'android:name': relayName,
    'android:exported': 'true',
    'android:noHistory': 'true',
    'android:excludeFromRecents': 'true',
    'android:theme': '@android:style/Theme.Translucent.NoTitleBar',
    'android:taskAffinity': '',
  });
});

test('preserves non-ride constraints in the shared filter on both receivers', () => {
  const sharedData = (name: string, scheme: string) =>
    filtersFor(result, name).find(filter => hasScheme(filter, scheme))?.data;
  expect({
    relay: sharedData(relayName, 'tawsila'),
    main: sharedData(mainName, 'exp+tawsila'),
  }).toEqual({
    relay: [
      { $: { 'android:scheme': 'tawsila' } },
      { $: { 'android:host': 'r' } },
      { $: { 'android:pathPrefix': '/shared' } },
      { $: { 'android:scheme': 'tawsila', 'android:host': 'ride', 'android:pathPattern': '/ride/.*' } },
      { $: { 'android:host': 'request', 'android:pathPrefix': '/requests' } },
    ],
    main: [
      { $: { 'android:scheme': 'exp+tawsila' } },
      { $: { 'android:host': 'r' } },
      { $: { 'android:pathPrefix': '/shared' } },
      { $: { 'android:host': 'ride', 'android:pathPattern': '/ride/.*' } },
      { $: { 'android:scheme': 'exp+tawsila', 'android:host': 'request', 'android:pathPrefix': '/requests' } },
    ],
  });
});

test('preserves autoVerify on the cloned filters', () => {
  expect(filtersFor(result, relayName).map(filter => filter.$?.['android:autoVerify']))
    .toEqual(['false', 'true']);
});

test('keeps dev-client, launcher and provider routing while moving ride-only filters', () => {
  const mainFilters = filtersFor(result, mainName);
  const untouched = (filter: ManifestIntentFilter) =>
    filter.action?.some(action => action.$['android:name'] === 'android.intent.action.MAIN') ||
    hasScheme(filter, 'provider-callback');

  expect({
    devClientReceivers: eligibleReceivers(result, 'exp+tawsila'),
    untouchedFilters: mainFilters.filter(untouched),
    filtersOnMain: mainFilters.length,
  }).toEqual({
    devClientReceivers: [mainName],
    untouchedFilters: filtersFor(baseline, mainName).filter(untouched),
    filtersOnMain: 3,
  });
});

test('moves ride ingress using only the existing permissions, schemes and hosts', () => {
  const values = (manifest: AndroidManifest, key: string) => [
    ...new Set(activities(manifest).flatMap(activity =>
      (activity['intent-filter'] ?? []).flatMap(filter => (filter.data ?? []).map(node => node.$[key]))
    ).filter(value => value !== undefined)),
  ].sort();
  expect({
    relayHasRideScheme: filtersFor(result, relayName).some(filter => hasScheme(filter, 'tawsila')),
    permissions: result.manifest['uses-permission'],
    sdk23Permissions: result.manifest['uses-permission-sdk-23'],
    schemes: values(result, schemeKey),
    hosts: values(result, hostKey),
  }).toEqual({
    relayHasRideScheme: true,
    permissions: baseline.manifest['uses-permission'],
    sdk23Permissions: baseline.manifest['uses-permission-sdk-23'],
    schemes: values(baseline, schemeKey),
    hosts: values(baseline, hostKey),
  });
});
