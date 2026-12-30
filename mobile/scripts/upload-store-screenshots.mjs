#!/usr/bin/env node
/**
 * Validate and upload localized App Store screenshots via App Store Connect API v1.
 * Zero external dependencies (uses Node/Bun built-in crypto & fetch).
 *
 * Dry-run validation (default, no credentials needed):
 *   bun scripts/upload-store-screenshots.mjs --dry-run
 *
 * Live upload to App Store Connect (requires ASC API key):
 *   ASC_KEY_ID=XXXXXXXXXX \
 *   ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx \
 *   ASC_PRIVATE_KEY_PATH=/path/to/AuthKey_XXXXXXXXXX.p8 \
 *   bun scripts/upload-store-screenshots.mjs --apply
 *
 * Optional flags:
 *   --locales=en-US,zh-Hant   Filter locales to validate/upload
 *   --devices=iphone,ipad     Filter devices to validate/upload
 *   --version=0.23.1          Target a specific editable App Store version
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_DIR = path.resolve(__dirname, '..');
const SCREENSHOTS_ROOT = path.join(MOBILE_DIR, 'store-assets', 'screenshots');
const EAS_CONFIG = JSON.parse(fs.readFileSync(path.join(MOBILE_DIR, 'eas.json'), 'utf8'));
const APP_ID = process.env.ASC_APP_ID || EAS_CONFIG.submit?.production?.ios?.ascAppId;

const DEVICE_SPECS = {
  iphone: {
    dir: 'iphone-6.9',
    displayType: 'APP_IPHONE_67',
    acceptedSizes: [
      [1320, 2868],
      [1290, 2796],
      [1284, 2778],
    ],
  },
  ipad: {
    dir: 'ipad-13',
    displayType: 'APP_IPAD_PRO_3GEN_129',
    acceptedSizes: [
      [2064, 2752],
      [2048, 2732],
    ],
  },
};

const ASC_BASE = 'https://api.appstoreconnect.apple.com/v1';

function readPngHeader(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(32);
    const bytes = fs.readSync(fd, buf, 0, 32, 0);
    if (bytes < 29) throw new Error(`File too small to be PNG: ${filePath}`);
    const sig = buf.subarray(0, 8);
    const expected = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (!sig.equals(expected)) throw new Error(`Invalid PNG signature: ${filePath}`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf.readUInt8(24);
    const colorType = buf.readUInt8(25);
    const hasAlpha = colorType === 4 || colorType === 6;
    return { width, height, bitDepth, colorType, hasAlpha };
  } finally {
    fs.closeSync(fd);
  }
}

function collectScreenshots({ localesFilter, devicesFilter }) {
  if (!fs.existsSync(SCREENSHOTS_ROOT)) {
    throw new Error(`Screenshots directory not found: ${SCREENSHOTS_ROOT}. Run generate-store-screenshots.mjs first.`);
  }
  const availableLocales = fs
    .readdirSync(SCREENSHOTS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const locales = localesFilter?.length
    ? availableLocales.filter((l) => localesFilter.includes(l))
    : availableLocales;
  const devices = devicesFilter?.length ? devicesFilter : Object.keys(DEVICE_SPECS);

  const plan = [];
  const errors = [];

  for (const locale of locales) {
    for (const devKey of devices) {
      const spec = DEVICE_SPECS[devKey];
      if (!spec) {
        errors.push(`Unknown device key "${devKey}"`);
        continue;
      }
      const dir = path.join(SCREENSHOTS_ROOT, locale, spec.dir);
      if (!fs.existsSync(dir)) {
        errors.push(`Missing screenshot directory: ${path.relative(MOBILE_DIR, dir)}`);
        continue;
      }
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.png'))
        .sort();
      if (files.length === 0 || files.length > 10) {
        errors.push(`${locale}/${spec.dir}: expected 1..10 PNGs, found ${files.length}`);
        continue;
      }

      const items = [];
      for (const file of files) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        const meta = readPngHeader(fullPath);
        const sizeOk = spec.acceptedSizes.some(([w, h]) => w === meta.width && h === meta.height);
        if (!sizeOk) {
          errors.push(
            `${locale}/${spec.dir}/${file}: invalid dimensions ${meta.width}x${meta.height} (expected ${spec.acceptedSizes.map(([w, h]) => `${w}x${h}`).join(' or ')})`
          );
        }
        if (meta.hasAlpha) {
          errors.push(`${locale}/${spec.dir}/${file}: PNG contains an alpha channel (Apple requires opaque RGB PNG)`);
        }
        items.push({ file, fullPath, size: stat.size, ...meta });
      }
      plan.push({ locale, devKey, displayType: spec.displayType, items });
    }
  }

  return { plan, errors };
}

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function createAscJwt() {
  const keyId = process.env.ASC_KEY_ID;
  const issuerId = process.env.ASC_ISSUER_ID;
  const keyPath = process.env.ASC_PRIVATE_KEY_PATH;
  const keyB64 = process.env.ASC_PRIVATE_KEY_BASE64;
  if (!keyId || !issuerId || (!keyPath && !keyB64)) {
    throw new Error('Set ASC_KEY_ID, ASC_ISSUER_ID, and ASC_PRIVATE_KEY_PATH (or ASC_PRIVATE_KEY_BASE64).');
  }
  const privateKey = keyB64
    ? Buffer.from(keyB64, 'base64').toString('utf8')
    : fs.readFileSync(keyPath, 'utf8');

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({ iss: issuerId, iat: now, exp: now + 15 * 60, aud: 'appstoreconnect-v1' })
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${base64url(sig)}`;
}

async function ascRequest(token, method, endpoint, body) {
  const url = endpoint.startsWith('http') ? endpoint : `${ASC_BASE}${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`ASC ${method} ${endpoint} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

async function uploadSet(token, localizationId, displayType, items) {
  const setsRes = await ascRequest(
    token,
    'GET',
    `/appStoreVersionLocalizations/${localizationId}/appScreenshotSets?limit=50`
  );
  let set = setsRes.data.find((s) => s.attributes.screenshotDisplayType === displayType);
  if (!set) {
    const created = await ascRequest(token, 'POST', '/appScreenshotSets', {
      data: {
        type: 'appScreenshotSets',
        attributes: { screenshotDisplayType: displayType },
        relationships: {
          appStoreVersionLocalization: {
            data: { type: 'appStoreVersionLocalizations', id: localizationId },
          },
        },
      },
    });
    set = created.data;
  }

  // Clear existing screenshots in this displayType set before uploading fresh ordered set
  const existing = await ascRequest(token, 'GET', `/appScreenshotSets/${set.id}/appScreenshots?limit=50`);
  for (const shot of existing.data) {
    await ascRequest(token, 'DELETE', `/appScreenshots/${shot.id}`);
  }

  const uploadedIds = [];
  for (const item of items) {
    const fileBytes = fs.readFileSync(item.fullPath);
    const md5 = crypto.createHash('md5').update(fileBytes).digest('hex');

    const reserve = await ascRequest(token, 'POST', '/appScreenshots', {
      data: {
        type: 'appScreenshots',
        attributes: {
          fileSize: fileBytes.length,
          fileName: item.file,
        },
        relationships: {
          appScreenshotSet: {
            data: { type: 'appScreenshotSets', id: set.id },
          },
        },
      },
    });

    const shotId = reserve.data.id;
    const ops = reserve.data.attributes.uploadOperations ?? [];
    for (const op of ops) {
      const chunk = fileBytes.subarray(op.offset, op.offset + op.length);
      const headers = {};
      for (const h of op.requestHeaders ?? []) {
        headers[h.name] = h.value;
      }
      const putRes = await fetch(op.url, { method: op.method, headers, body: chunk });
      if (!putRes.ok) {
        throw new Error(`Upload chunk failed for ${item.file}: ${putRes.status} ${await putRes.text()}`);
      }
    }

    await ascRequest(token, 'PATCH', `/appScreenshots/${shotId}`, {
      data: {
        type: 'appScreenshots',
        id: shotId,
        attributes: {
          uploaded: true,
          sourceFileChecksum: md5,
        },
      },
    });
    uploadedIds.push({ type: 'appScreenshots', id: shotId });
  }

  // Lock exact 01..07 narrative order
  await ascRequest(token, 'PATCH', `/appScreenshotSets/${set.id}/relationships/appScreenshots`, {
    data: uploadedIds,
  });
}

function parseArgs(argv) {
  let apply = false;
  let localesFilter = null;
  let devicesFilter = null;
  let targetVersion = null;
  for (const arg of argv) {
    if (arg === '--apply') apply = true;
    else if (arg === '--dry-run') apply = false;
    else if (arg.startsWith('--locales=')) {
      localesFilter = arg.slice('--locales='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--devices=')) {
      devicesFilter = arg.slice('--devices='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--version=')) {
      targetVersion = arg.slice('--version='.length).trim();
    }
  }
  return { apply, localesFilter, devicesFilter, targetVersion };
}

async function main() {
  const { apply, localesFilter, devicesFilter, targetVersion } = parseArgs(process.argv.slice(2));
  const { plan, errors } = collectScreenshots({ localesFilter, devicesFilter });

  if (errors.length > 0) {
    console.error('Screenshot validation failed:');
    for (const err of errors) console.error(`  ✗ ${err}`);
    process.exit(1);
  }

  const totalFiles = plan.reduce((sum, entry) => sum + entry.items.length, 0);
  console.log(`✓ Validated ${totalFiles} opaque RGB PNG screenshots across ${plan.length} locale/device sets.`);
  for (const entry of plan) {
    const sample = entry.items[0];
    console.log(`  • ${entry.locale.padEnd(8)} ${entry.displayType.padEnd(22)} ${entry.items.length} slides (${sample.width}×${sample.height})`);
  }

  if (!apply) {
    console.log('\nDry-run complete. Re-run with --apply and ASC_KEY_ID/ASC_ISSUER_ID/ASC_PRIVATE_KEY_PATH to upload to App Store Connect.');
    return;
  }

  if (!APP_ID) {
    throw new Error('Could not resolve ascAppId from mobile/eas.json or ASC_APP_ID.');
  }

  const token = createAscJwt();
  const versionsRes = await ascRequest(
    token,
    'GET',
    `/apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&limit=20`
  );
  const editableStates = new Set([
    'PREPARE_FOR_SUBMISSION',
    'DEVELOPER_REJECTED',
    'REJECTED',
    'METADATA_REJECTED',
    'WAITING_FOR_REVIEW',
  ]);
  const version = versionsRes.data.find((v) =>
    targetVersion
      ? v.attributes.versionString === targetVersion
      : editableStates.has(v.attributes.appStoreState)
  );
  if (!version) {
    throw new Error(
      `No editable iOS App Store version found${targetVersion ? ` matching ${targetVersion}` : ''}. Create the new version in App Store Connect first.`
    );
  }
  console.log(`\nUploading to App Store Connect: app ${APP_ID}, version ${version.attributes.versionString} (${version.attributes.appStoreState})`);

  const locsRes = await ascRequest(
    token,
    'GET',
    `/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`
  );
  const locByCode = new Map(locsRes.data.map((l) => [l.attributes.locale, l]));

  for (const entry of plan) {
    let loc = locByCode.get(entry.locale);
    if (!loc) {
      const created = await ascRequest(token, 'POST', '/appStoreVersionLocalizations', {
        data: {
          type: 'appStoreVersionLocalizations',
          attributes: { locale: entry.locale },
          relationships: {
            appStoreVersion: {
              data: { type: 'appStoreVersions', id: version.id },
            },
          },
        },
      });
      loc = created.data;
      locByCode.set(entry.locale, loc);
      console.log(`  + Created App Store localization: ${entry.locale}`);
    }
    console.log(`  ↑ Uploading ${entry.items.length} slides for ${entry.locale} (${entry.displayType})...`);
    await uploadSet(token, loc.id, entry.displayType, entry.items);
  }

  console.log('\n✓ All App Store screenshots uploaded and ordered cleanly!');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
