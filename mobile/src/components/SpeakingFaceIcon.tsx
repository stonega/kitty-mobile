import React, { useMemo } from 'react';
import { Image } from 'expo-image';
import { fromByteArray } from 'base64-js';

interface SpeakingFaceIconProps {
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

function buildSpeakingFaceSvg(color: string): string {
  const safeColor = color.replace(/["'<>]/g, '');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">` +
    `<path d="M 2.3 21.0 C 2.9 19.0 4.2 18.0 5.4 17.4 L 5.4 16.0 C 3.4 14.5 2.4 12.1 2.4 9.4 C 2.4 5.2 5.4 2.3 9.1 2.3 C 11.9 2.3 13.6 4.1 13.9 6.6 L 15.5 9.4 C 15.8 10.0 15.3 10.6 14.6 10.6 L 13.5 10.6 L 13.5 11.6 L 14.2 12.0 L 11.4 13.2 L 14.1 14.5 L 13.7 16.2 C 13.4 17.3 12.4 17.9 11.1 17.9 L 10.2 17.9 L 10.2 18.8 C 11.3 19.3 12.1 20.0 12.5 21.0" fill="none" stroke="${safeColor}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M 17.4 10.8 C 18.8 12.1 18.8 14.3 17.4 15.6" fill="none" stroke="${safeColor}" stroke-width="1.5" stroke-linecap="round"/>` +
    `<path d="M 20.0 8.6 C 22.3 11.2 22.3 15.2 20.0 17.8" fill="none" stroke="${safeColor}" stroke-width="1.5" stroke-linecap="round"/>` +
    `</svg>`
  );
}

function getSpeakingFaceUri(color: string): string {
  const cached = uriCache.get(color);
  if (cached) return cached;
  const svg = buildSpeakingFaceSvg(color);
  const uri = `data:image/svg+xml;base64,${encodeAsciiBase64(svg)}`;
  uriCache.set(color, uri);
  return uri;
}

export function SpeakingFaceIcon({ size = 20, color }: SpeakingFaceIconProps) {
  const uri = useMemo(() => getSpeakingFaceUri(color), [color]);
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
