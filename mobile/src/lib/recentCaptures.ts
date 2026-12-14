import type { AssetMetadata } from 'expo-media-library';

// Coming back from the camera should never populate a draft with hours-old photos.
export const CAPTURE_WINDOW_MS = 2 * 60 * 1000;

export function recentCaptures(assets: AssetMetadata[], since: number, now: number) {
  if (!since) return [];
  const cutoff = Math.max(since, now - CAPTURE_WINDOW_MS);
  return assets
    .map(asset => ({ asset, time: asset.creationTime ?? asset.modificationTime ?? 0 }))
    .filter(({ time }) => time > cutoff && time <= now)
    .sort((a, b) => b.time - a.time);
}

export function isAndroidCapture(uri: string) {
  // Some system cameras save directly into Pictures instead of DCIM/Camera.
  return /\/(DCIM|Pictures)\/(Camera|Screenshots?)\/[^/]+$/i.test(uri) ||
    /\/(DCIM|Pictures)\/(IMG|PXL|Screenshot)_\d{8}[_-]\d{6}[^/]*\.(jpe?g|heic|png|webp)$/i.test(uri);
}

export function isIOSCapture(asset: AssetMetadata) {
  return asset.mediaSubtypes?.some(type => type === 'screenshot') ||
    /^IMG_\d+\.(heic|heif|jpe?g)$/i.test(asset.filename ?? '');
}
