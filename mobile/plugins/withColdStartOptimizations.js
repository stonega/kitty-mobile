const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withDangerousMod,
  withGradleProperties,
} = require('expo/config-plugins');

const TOOLS_NAMESPACE = 'http://schemas.android.com/tools';
const FIREBASE_INIT_PROVIDER = 'com.google.firebase.provider.FirebaseInitProvider';
const FIREBASE_INIT_AUTHORITY = '${applicationId}.firebaseinitprovider';
const DOCUMENT_SCANNER_PROP = 'expo.camera.document-scanner-enabled';
const RAW_KEEP_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools"
  tools:keep="@raw/assets_*" />
`;

/**
 * Removes FirebaseInitProvider from the merged AndroidManifest.xml.
 *
 * `expo-notifications` depends on `firebase-messaging`, which merges
 * `FirebaseInitProvider` (initOrder=100, running synchronously before
 * Application.onCreate). This app uses local notifications only (no
 * google-services.json, no FCM push tokens/topics), and all local
 * notification paths in `expo-notifications` (channels, scheduling,
 * presentation, permissions, tap responses) operate without FirebaseApp.
 */
function applyManifestOptimizations(androidManifest) {
  if (!androidManifest.manifest) {
    androidManifest.manifest = {};
  }
  if (!androidManifest.manifest.$) {
    androidManifest.manifest.$ = {};
  }
  if (!androidManifest.manifest.$['xmlns:tools']) {
    androidManifest.manifest.$['xmlns:tools'] = TOOLS_NAMESPACE;
  }

  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  if (!Array.isArray(mainApplication.provider)) {
    mainApplication.provider = [];
  }

  mainApplication.provider = mainApplication.provider.filter(
    (provider) => provider?.$?.['android:name'] !== FIREBASE_INIT_PROVIDER
  );

  mainApplication.provider.push({
    $: {
      'android:name': FIREBASE_INIT_PROVIDER,
      'android:authorities': FIREBASE_INIT_AUTHORITY,
      'tools:node': 'remove',
    },
  });

  return androidManifest;
}

/**
 * Disables `expo-camera`'s optional ML Kit document scanner dependency in
 * gradle.properties so `play-services-mlkit-document-scanner` and its
 * startup initialization are excluded from the APK (camera is only used
 * for QR pairing codes).
 */
function applyGradlePropertiesOptimizations(gradleProperties) {
  const existing = gradleProperties.find(
    (item) => item.type === 'property' && item.key === DOCUMENT_SCANNER_PROP
  );

  if (existing) {
    existing.value = 'false';
  } else {
    gradleProperties.push({
      type: 'property',
      key: DOCUMENT_SCANNER_PROP,
      value: 'false',
    });
  }

  return gradleProperties;
}

const withRemoveFirebaseInitProvider = (config) =>
  withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = applyManifestOptimizations(modConfig.modResults);
    return modConfig;
  });

const withDisableCameraDocumentScanner = (config) =>
  withGradleProperties(config, (modConfig) => {
    modConfig.modResults = applyGradlePropertiesOptimizations(modConfig.modResults);
    return modConfig;
  });

const withKeepExternalizedRawAssets = (config) =>
  withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const rawDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'raw'
      );
      fs.mkdirSync(rawDir, { recursive: true });
      const keepFile = path.join(rawDir, 'keep.xml');
      if (!fs.existsSync(keepFile) || fs.readFileSync(keepFile, 'utf8') !== RAW_KEEP_XML) {
        fs.writeFileSync(keepFile, RAW_KEEP_XML, 'utf8');
      }
      return modConfig;
    },
  ]);

const withColdStartOptimizations = (config) => {
  config = withRemoveFirebaseInitProvider(config);
  config = withDisableCameraDocumentScanner(config);
  config = withKeepExternalizedRawAssets(config);
  return config;
};

const plugin = createRunOncePlugin(
  withColdStartOptimizations,
  'with-cold-start-optimizations',
  '1.0.0'
);

plugin.applyManifestOptimizations = applyManifestOptimizations;
plugin.applyGradlePropertiesOptimizations = applyGradlePropertiesOptimizations;

module.exports = plugin;
