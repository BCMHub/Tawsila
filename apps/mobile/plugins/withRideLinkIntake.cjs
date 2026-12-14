const { AndroidConfig: { Manifest }, withFinalizedMod } = require('expo/config-plugins');
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const rideScheme = 'tawsila';
const schemeKey = 'android:scheme';
const relayName = 'com.designmasr.tawsila.links.RideLinkActivity';

function handlesRideLinks(filter) {
  const hasName = (nodes, name) => nodes?.some(node => node.$['android:name'] === name);
  return hasName(filter.action, 'android.intent.action.VIEW') &&
    hasName(filter.category, 'android.intent.category.DEFAULT') &&
    hasName(filter.category, 'android.intent.category.BROWSABLE') &&
    filter.data?.some(node => node.$[schemeKey] === rideScheme);
}

// Android combines all <data> elements in a filter. Removing a scheme must
// retain any authority, path or MIME constraints from the same element.
function removeSchemes(data, shouldRemove) {
  return data.flatMap(node => {
    const { [schemeKey]: scheme, ...constraints } = node.$;
    if (!scheme || !shouldRemove(scheme)) return [node];
    return Object.keys(constraints).length ? [{ ...node, $: constraints }] : [];
  });
}

module.exports = function withRideLinkIntake(config) {
  return withFinalizedMod(config, ['android', async config => {
    if (config.modRequest.introspect) return config;

    const manifestPath = join(config.modRequest.platformProjectRoot, 'app/src/main/AndroidManifest.xml');
    const manifest = await Manifest.readAndroidManifestAsync(manifestPath);
    const main = Manifest.getMainActivityOrThrow(manifest);
    const rideFilters = [];
    const mainFilters = (main['intent-filter'] ?? []).flatMap(filter => {
      if (!handlesRideLinks(filter)) return [filter];

      rideFilters.push({ ...filter, data: removeSchemes(filter.data, scheme => scheme !== rideScheme) });
      const data = removeSchemes(filter.data, scheme => scheme === rideScheme);
      // Remove a ride-only filter as a whole so its constraints cannot match without a scheme.
      return data.some(node => node.$[schemeKey]) ? [{ ...filter, data }] : [];
    });
    if (!rideFilters.length) return config;

    main['intent-filter'] = mainFilters;
    const application = Manifest.getMainApplicationOrThrow(manifest);
    const activities = application.activity ??= [];
    let relay = activities.find(activity => activity.$['android:name'] === relayName);
    if (!relay) {
      relay = {
        $: {
          'android:name': relayName,
          'android:exported': 'true',
          'android:noHistory': 'true',
          'android:excludeFromRecents': 'true',
          'android:theme': '@android:style/Theme.Translucent.NoTitleBar',
          'android:taskAffinity': '',
        },
      };
      activities.push(relay);
    }

    const relayFilters = relay['intent-filter'] ??= [];
    for (const filter of rideFilters) {
      if (!relayFilters.some(existing => isDeepStrictEqual(existing, filter))) relayFilters.push(filter);
    }
    await Manifest.writeAndroidManifestAsync(manifestPath, manifest);
    return config;
  }]);
};
