import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const withColdStartOptimizations = require('../plugins/withColdStartOptimizations.js');

const {
  applyManifestOptimizations,
  applyGradlePropertiesOptimizations,
} = withColdStartOptimizations;

test('applyManifestOptimizations adds xmlns:tools and FirebaseInitProvider removal', () => {
  const manifest = {
    manifest: {
      $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
      application: [
        {
          $: { 'android:name': '.MainApplication' },
          provider: [
            {
              $: {
                'android:name': 'androidx.core.content.FileProvider',
                'android:authorities': '${applicationId}.fileprovider',
              },
            },
          ],
        },
      ],
    },
  };

  const result = applyManifestOptimizations(manifest);
  assert.equal(result.manifest.$['xmlns:tools'], 'http://schemas.android.com/tools');
  const providers = result.manifest.application[0].provider;
  assert.equal(providers.length, 2);
  assert.deepEqual(providers[1], {
    $: {
      'android:name': 'com.google.firebase.provider.FirebaseInitProvider',
      'android:authorities': '${applicationId}.firebaseinitprovider',
      'tools:node': 'remove',
    },
  });

  // Idempotent when applied twice.
  const second = applyManifestOptimizations(result);
  const firebaseProviders = second.manifest.application[0].provider.filter(
    (p) => p.$?.['android:name'] === 'com.google.firebase.provider.FirebaseInitProvider'
  );
  assert.equal(firebaseProviders.length, 1);
  assert.equal(second.manifest.application[0].provider.length, 2);
});

test('applyGradlePropertiesOptimizations disables expo-camera document scanner idempotently', () => {
  const props = [
    { type: 'property', key: 'android.useAndroidX', value: 'true' },
  ];

  applyGradlePropertiesOptimizations(props);
  assert.deepEqual(
    props.filter((p) => p.key === 'expo.camera.document-scanner-enabled'),
    [{ type: 'property', key: 'expo.camera.document-scanner-enabled', value: 'false' }]
  );

  // Updates an existing true value without duplicating.
  const existingTrue = [
    { type: 'property', key: 'expo.camera.document-scanner-enabled', value: 'true' },
  ];
  applyGradlePropertiesOptimizations(existingTrue);
  assert.deepEqual(existingTrue, [
    { type: 'property', key: 'expo.camera.document-scanner-enabled', value: 'false' },
  ]);
});

test('withColdStartOptimizations registers manifest and gradleProperties mods on Expo config', () => {
  const config = withColdStartOptimizations({ name: 'test', slug: 'test' });
  assert.equal(typeof config.mods?.android?.manifest, 'function');
  assert.equal(typeof config.mods?.android?.gradleProperties, 'function');
});
