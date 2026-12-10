import { createContext, useContext } from 'react';
import type { TerminalThemeColors } from '../types/kitty';

export interface AppPalette {
  bg: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentText: string;
  success: string;
  warning: string;
  danger: string;
  isDark: boolean;
}

export const DEFAULT_PALETTE: AppPalette = {
  bg: '#0d1117',
  surface: '#161b22',
  surfaceElevated: '#21262d',
  border: '#30363d',
  text: '#e6edf3',
  textMuted: '#8b949e',
  accent: '#58a6ff',
  accentText: '#000000',
  success: '#3fb950',
  warning: '#d29922',
  danger: '#f85149',
  isDark: true,
};

type RGB = [number, number, number];

function parseHex(hex?: string | null): RGB | null {
  if (!hex || typeof hex !== 'string') return null;
  let cleaned = hex.trim();
  if (cleaned.startsWith('#')) cleaned = cleaned.slice(1);
  if (cleaned.length === 3) {
    cleaned = cleaned
      .split('')
      .map((c) => c + c)
      .join('');
  } else if (cleaned.length === 8) {
    cleaned = cleaned.slice(0, 6);
  }
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  return [
    parseInt(cleaned.slice(0, 2), 16),
    parseInt(cleaned.slice(2, 4), 16),
    parseInt(cleaned.slice(4, 6), 16),
  ];
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function toHex([r, g, b]: RGB): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => clampByte(v).toString(16).padStart(2, '0'))
      .join('')
  );
}

function relativeLuminance([r, g, b]: RGB): number {
  const linear = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(a: RGB, b: RGB): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function blend(base: RGB, target: RGB, ratio: number): RGB {
  const t = Math.max(0, Math.min(1, ratio));
  return [
    clampByte(base[0] + (target[0] - base[0]) * t),
    clampByte(base[1] + (target[1] - base[1]) * t),
    clampByte(base[2] + (target[2] - base[2]) * t),
  ];
}

function pickContrastText(bg: RGB): '#000000' | '#ffffff' {
  const blackContrast = contrastRatio(bg, [0, 0, 0]);
  const whiteContrast = contrastRatio(bg, [255, 255, 255]);
  return blackContrast >= whiteContrast ? '#000000' : '#ffffff';
}

function ensureReadableColor(
  candidate: string | undefined,
  surfaceRgb: RGB,
  isDark: boolean,
  fallback: string,
  minContrast = 3.0
): string {
  const parsed = parseHex(candidate);
  if (!parsed) return fallback;
  if (contrastRatio(parsed, surfaceRgb) >= minContrast) {
    return toHex(parsed);
  }
  const target: RGB = isDark ? [255, 255, 255] : [0, 0, 0];
  for (const step of [0.2, 0.35, 0.5, 0.65]) {
    const adjusted = blend(parsed, target, step);
    if (contrastRatio(adjusted, surfaceRgb) >= minContrast) {
      return toHex(adjusted);
    }
  }
  return fallback;
}

export function deriveAppPalette(colors: TerminalThemeColors | null): AppPalette {
  if (!colors) return DEFAULT_PALETTE;

  const hasAnyColor = Boolean(
    colors.background ||
      colors.foreground ||
      colors.activeTabBackground ||
      colors.activeBorderColor ||
      colors.blue ||
      colors.cyan
  );
  if (!hasAnyColor) return DEFAULT_PALETTE;

  const bgRgb: RGB = parseHex(colors.background) ?? [13, 17, 23];
  const bgLum = relativeLuminance(bgRgb);
  const isDark = bgLum < 0.35;

  const defaultFg: RGB = isDark ? [230, 237, 243] : [26, 32, 44];
  const parsedFg = parseHex(colors.foreground);
  const fgRgb: RGB =
    parsedFg && contrastRatio(bgRgb, parsedFg) >= 4.5 ? parsedFg : defaultFg;

  const surfaceRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.07)
    : blend(bgRgb, [0, 0, 0], 0.045);

  const surfaceElevatedRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.13)
    : blend(bgRgb, [0, 0, 0], 0.09);

  const borderRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.2)
    : blend(bgRgb, [0, 0, 0], 0.16);

  let textMutedRgb: RGB = blend(fgRgb, bgRgb, 0.38);
  if (contrastRatio(textMutedRgb, surfaceRgb) < 3.5) {
    textMutedRgb = blend(fgRgb, bgRgb, 0.25);
  }

  const accentCandidates = [
    colors.activeTabBackground,
    colors.activeBorderColor,
    colors.blue,
    colors.cyan,
    colors.brightBlue,
    colors.brightCyan,
    colors.cursor,
  ];
  let accentRgb: RGB | null = null;
  for (const candidate of accentCandidates) {
    const parsed = parseHex(candidate);
    if (!parsed) continue;
    if (contrastRatio(parsed, bgRgb) >= 2.2 && contrastRatio(parsed, surfaceRgb) >= 2.0) {
      accentRgb = parsed;
      break;
    }
  }
  if (!accentRgb) {
    accentRgb = isDark ? [88, 166, 255] : [9, 105, 218];
  }

  const accentText = pickContrastText(accentRgb);

  const success = ensureReadableColor(
    colors.green || colors.brightGreen,
    surfaceRgb,
    isDark,
    isDark ? '#3fb950' : '#1a7f37'
  );
  const warning = ensureReadableColor(
    colors.yellow || colors.brightYellow,
    surfaceRgb,
    isDark,
    isDark ? '#d29922' : '#9a6700'
  );
  const danger = ensureReadableColor(
    colors.red || colors.brightRed,
    surfaceRgb,
    isDark,
    isDark ? '#f85149' : '#cf222e'
  );

  return {
    bg: toHex(bgRgb),
    surface: toHex(surfaceRgb),
    surfaceElevated: toHex(surfaceElevatedRgb),
    border: toHex(borderRgb),
    text: toHex(fgRgb),
    textMuted: toHex(textMutedRgb),
    accent: toHex(accentRgb),
    accentText,
    success,
    warning,
    danger,
    isDark,
  };
}

export const AppThemeContext = createContext<AppPalette>(DEFAULT_PALETTE);

export function useAppTheme(): AppPalette {
  return useContext(AppThemeContext);
}
