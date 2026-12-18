import React, { useMemo } from 'react';
import { Image } from 'expo-image';
import { fromByteArray } from 'base64-js';

interface VoiceInputIconProps {
  size?: number;
  color: string;
}

const uriCache = new Map<string, string>();

function encodeAsciiBase64(input: string): string {
  const bytes = new Uint8Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    bytes[i] = input.charCodeAt(i) & 0xff;
  }
  return fromByteArray(bytes);
}

function buildTransceiverSvg(color: string): string {
  const safeColor = color.replace(/["'<>]/g, '');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">` +
    `<path d="M 9.3 6.8 L 9.3 2.4" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round"/>` +
    `<path d="M 15.3 6.8 L 15.3 5.1" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round"/>` +
    `<rect x="7.2" y="6.8" width="11.2" height="14.6" rx="2.4" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linejoin="round"/>` +
    `<path d="M 5.1 10.2 L 5.1 13.4" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round"/>` +
    `<rect x="9.9" y="9.5" width="5.8" height="3.6" rx="0.8" fill="none" stroke="${safeColor}" stroke-width="1.45"/>` +
    `<line x1="10.2" y1="16.1" x2="15.4" y2="16.1" stroke="${safeColor}" stroke-width="1.55" stroke-linecap="round"/>` +
    `<line x1="10.2" y1="18.6" x2="15.4" y2="18.6" stroke="${safeColor}" stroke-width="1.55" stroke-linecap="round"/>` +
    `</svg>`
  );
}

function getVoiceInputUri(color: string): string {
  const cached = uriCache.get(color);
  if (cached) return cached;
  const svg = buildTransceiverSvg(color);
  const uri = `data:image/svg+xml;base64,${encodeAsciiBase64(svg)}`;
  uriCache.set(color, uri);
  return uri;
}

export function VoiceInputIcon({ size = 20, color }: VoiceInputIconProps) {
  const uri = useMemo(() => getVoiceInputUri(color), [color]);
  return (
    <Image
      source={{ uri }}
      style={{ width: size, height: size }}
      contentFit="contain"
      transition={0}
      accessible={false}
    />
  );
}
