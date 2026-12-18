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
    `<path d="M 2.5 20.4 C 3.0 18.5 4.2 17.6 5.4 17.0 C 5.8 16.8 5.8 16.2 5.4 15.8 C 3.8 14.3 2.9 12.2 2.9 9.7 C 2.9 5.9 5.8 3.2 9.3 3.2 C 12.1 3.2 13.9 4.9 14.2 7.5 L 15.5 10.4 C 15.8 11.1 15.3 11.8 14.5 11.8 L 13.8 11.8 L 13.8 14.2 C 13.8 15.8 12.8 16.8 11.2 16.8 L 10.4 16.8 C 10.2 17.6 10.6 18.2 11.3 18.6 C 12.1 19.0 12.7 19.6 13.0 20.4" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M 17.3 9.7 C 18.7 11.2 18.7 13.8 17.3 15.3" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round"/>` +
    `<path d="M 19.8 7.4 C 22.1 10.2 22.1 14.8 19.8 17.6" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round"/>` +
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
