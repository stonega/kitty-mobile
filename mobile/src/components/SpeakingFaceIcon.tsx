import React, { useMemo } from 'react';
import { Image } from 'expo-image';
import { fromByteArray } from 'base64-js';

interface SpeakingFaceIconProps {
  size?: number;
  color: string;
  variant?: 'filled' | 'outline';
}

const uriCache = new Map<string, string>();

function encodeAsciiBase64(input: string): string {
  const bytes = new Uint8Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    bytes[i] = input.charCodeAt(i) & 0xff;
  }
  return fromByteArray(bytes);
}

function buildSpeakingFaceSvg(color: string, variant: 'filled' | 'outline'): string {
  const safeColor = color.replace(/["'<>]/g, '');
  if (variant === 'outline') {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">` +
      `<path d="M 4.4 20.4 L 4.4 16.4 C 2.7 14.9 1.9 12.8 1.9 10.4 C 1.9 6.2 4.9 3.2 8.7 3.2 C 11.4 3.2 13.1 4.9 13.4 7.4 L 14.7 10.5 C 14.9 11.1 14.5 11.7 13.8 11.7 L 13.1 11.7 M 12.0 13.9 L 13.3 15.0 L 13.0 16.5 C 12.8 17.6 11.9 18.3 10.7 18.3 L 9.8 18.3 L 9.8 20.4" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<circle cx="9.8" cy="9.0" r="0.85" fill="${safeColor}"/>` +
      `<path d="M 16.8 11.2 C 18.1 12.7 18.1 15.1 16.8 16.6" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round"/>` +
      `<path d="M 19.6 8.9 C 21.8 11.6 21.8 16.2 19.6 18.9" fill="none" stroke="${safeColor}" stroke-width="1.65" stroke-linecap="round"/>` +
      `</svg>`
    );
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">` +
    `<path d="M 4.6 20.0 L 4.6 16.3 C 2.8 14.8 2.0 12.6 2.0 10.2 C 2.0 6.0 5.0 3.0 8.9 3.0 C 11.7 3.0 13.5 4.8 13.9 7.4 L 15.2 10.6 C 15.5 11.3 15.0 12.0 14.2 12.0 L 13.4 12.0 L 13.7 12.9 L 11.6 13.8 L 13.7 14.8 L 13.4 16.5 C 13.2 17.7 12.3 18.4 11.0 18.4 L 10.2 18.4 L 10.2 20.0 C 10.2 20.4 9.9 20.7 9.5 20.7 L 5.3 20.7 C 4.9 20.7 4.6 20.4 4.6 20.0 Z" fill="${safeColor}"/>` +
    `<path d="M 17.0 11.2 C 18.4 12.7 18.4 15.1 17.0 16.6" fill="none" stroke="${safeColor}" stroke-width="1.85" stroke-linecap="round"/>` +
    `<path d="M 19.8 8.9 C 22.0 11.6 22.0 16.2 19.8 18.9" fill="none" stroke="${safeColor}" stroke-width="1.85" stroke-linecap="round"/>` +
    `</svg>`
  );
}

function getSpeakingFaceUri(color: string, variant: 'filled' | 'outline'): string {
  const key = `${variant}:${color}`;
  const cached = uriCache.get(key);
  if (cached) return cached;
  const svg = buildSpeakingFaceSvg(color, variant);
  const uri = `data:image/svg+xml;base64,${encodeAsciiBase64(svg)}`;
  uriCache.set(key, uri);
  return uri;
}

export function SpeakingFaceIcon({
  size = 20,
  color,
  variant = 'filled',
}: SpeakingFaceIconProps) {
  const uri = useMemo(() => getSpeakingFaceUri(color, variant), [color, variant]);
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
