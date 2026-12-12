import { createContext, useContext } from 'react';
import { Platform } from 'react-native';
import type { AppThemePreset, TerminalThemeColors } from '../types/kitty';

export const MONO_FONT = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

export interface AppPalette {
  bg: string;
  chassis: string;
  recessed: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  bezelLight: string;
  bezelDark: string;
  hairline: string;
  ledOff: string;
  text: string;
  textMuted: string;
  accent: string;
  accentText: string;
  success: string;
  warning: string;
  danger: string;
  isDark: boolean;
  preset: AppThemePreset;
}

export const RACK_CYAN_PALETTE: AppPalette = {
  bg: '#0e1116',
  chassis: '#090b0f',
  recessed: '#0a0d11',
  surface: '#151a21',
  surfaceElevated: '#1d242d',
  border: '#2b3440',
  bezelLight: 'rgba(255, 255, 255, 0.07)',
  bezelDark: '#1c222b',
  hairline: '#222a34',
  ledOff: '#27303b',
  text: '#e6edf3',
  textMuted: '#8894a2',
  accent: '#38bdf8',
  accentText: '#04121b',
  success: '#22c55e',
  warning: '#f59e0b',
  danger: '#ef4444',
  isDark: true,
  preset: 'rack-cyan',
};

export const RACK_AMBER_PALETTE: AppPalette = {
  bg: '#121110',
  chassis: '#0c0b0a',
  recessed: '#0d0c0b',
  surface: '#1b1917',
  surfaceElevated: '#262320',
  border: '#3a342e',
  bezelLight: 'rgba(255, 244, 224, 0.07)',
  bezelDark: '#2a2520',
  hairline: '#2b2723',
  ledOff: '#342f2a',
  text: '#f3eee8',
  textMuted: '#9e958a',
  accent: '#f59e0b',
  accentText: '#160e02',
  success: '#4ade80',
  warning: '#fbbf24',
  danger: '#f87171',
  isDark: true,
  preset: 'rack-amber',
};

export const RACK_PHOSPHOR_PALETTE: AppPalette = {
  bg: '#0b100d',
  chassis: '#070b08',
  recessed: '#080d0a',
  surface: '#121a15',
  surfaceElevated: '#1a261e',
  border: '#283b2f',
  bezelLight: 'rgba(187, 247, 208, 0.07)',
  bezelDark: '#19261e',
  hairline: '#1f2e25',
  ledOff: '#233329',
  text: '#e4f5ea',
  textMuted: '#7f9e8a',
  accent: '#34d399',
  accentText: '#041a10',
  success: '#22c55e',
  warning: '#eab308',
  danger: '#f87171',
  isDark: true,
  preset: 'rack-phosphor',
};

export const RACK_SILVER_PALETTE: AppPalette = {
  bg: '#e5e7eb',
  chassis: '#d8dce2',
  recessed: '#dcdfe5',
  surface: '#f1f3f5',
  surfaceElevated: '#ffffff',
  border: '#c2c8d1',
  bezelLight: 'rgba(255, 255, 255, 0.85)',
  bezelDark: '#b2b9c4',
  hairline: '#cfd5dd',
  ledOff: '#bcc3ce',
  text: '#141920',
  textMuted: '#586270',
  accent: '#ea580c',
  accentText: '#ffffff',
  success: '#16a34a',
  warning: '#d97706',
  danger: '#dc2626',
  isDark: false,
  preset: 'rack-silver',
};

export const APP_THEME_PRESETS: {
  id: AppThemePreset;
  labelKey: 'theme.rackCyan.label' | 'theme.rackAmber.label' | 'theme.rackPhosphor.label' | 'theme.rackSilver.label';
  descKey: 'theme.rackCyan.desc' | 'theme.rackAmber.desc' | 'theme.rackPhosphor.desc' | 'theme.rackSilver.desc';
  code: string;
  palette: AppPalette;
}[] = [
  {
    id: 'rack-cyan',
    labelKey: 'theme.rackCyan.label',
    descKey: 'theme.rackCyan.desc',
    code: 'RACK-CY',
    palette: RACK_CYAN_PALETTE,
  },
  {
    id: 'rack-amber',
    labelKey: 'theme.rackAmber.label',
    descKey: 'theme.rackAmber.desc',
    code: 'RACK-AM',
    palette: RACK_AMBER_PALETTE,
  },
  {
    id: 'rack-phosphor',
    labelKey: 'theme.rackPhosphor.label',
    descKey: 'theme.rackPhosphor.desc',
    code: 'RACK-PH',
    palette: RACK_PHOSPHOR_PALETTE,
  },
  {
    id: 'rack-silver',
    labelKey: 'theme.rackSilver.label',
    descKey: 'theme.rackSilver.desc',
    code: 'RACK-AL',
    palette: RACK_SILVER_PALETTE,
  },
];

export const DEFAULT_PALETTE: AppPalette = RACK_CYAN_PALETTE;

export function getPresetPalette(preset: AppThemePreset): AppPalette {
  switch (preset) {
    case 'rack-amber':
      return RACK_AMBER_PALETTE;
    case 'rack-phosphor':
      return RACK_PHOSPHOR_PALETTE;
    case 'rack-silver':
      return RACK_SILVER_PALETTE;
    case 'rack-cyan':
    default:
      return RACK_CYAN_PALETTE;
  }
}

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

export function deriveAppPalette(
  colors: TerminalThemeColors | null,
  fallbackPreset: AppThemePreset = 'rack-cyan'
): AppPalette {
  const fallback = getPresetPalette(fallbackPreset);
  if (!colors) return fallback;

  const hasAnyColor = Boolean(
    colors.background ||
      colors.foreground ||
      colors.activeTabBackground ||
      colors.activeBorderColor ||
      colors.blue ||
      colors.cyan
  );
  if (!hasAnyColor) return fallback;

  const bgRgb: RGB = parseHex(colors.background) ?? [14, 17, 22];
  const bgLum = relativeLuminance(bgRgb);
  const isDark = bgLum < 0.35;

  const defaultFg: RGB = isDark ? [230, 237, 243] : [26, 32, 44];
  const parsedFg = parseHex(colors.foreground);
  const fgRgb: RGB =
    parsedFg && contrastRatio(bgRgb, parsedFg) >= 4.5 ? parsedFg : defaultFg;

  const chassisRgb: RGB = isDark
    ? blend(bgRgb, [0, 0, 0], 0.28)
    : blend(bgRgb, [0, 0, 0], 0.08);

  const recessedRgb: RGB = isDark
    ? blend(bgRgb, [0, 0, 0], 0.22)
    : blend(bgRgb, [0, 0, 0], 0.065);

  const surfaceRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.065)
    : blend(bgRgb, [0, 0, 0], 0.04);

  const surfaceElevatedRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.125)
    : blend(bgRgb, [0, 0, 0], 0.085);

  const borderRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.2)
    : blend(bgRgb, [0, 0, 0], 0.18);

  const hairlineRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.12)
    : blend(bgRgb, [0, 0, 0], 0.1);

  const ledOffRgb: RGB = isDark
    ? blend(bgRgb, [255, 255, 255], 0.16)
    : blend(bgRgb, [0, 0, 0], 0.14);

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
    accentRgb = isDark ? [56, 189, 248] : [2, 132, 199];
  }

  const accentText = pickContrastText(accentRgb);

  const success = isDark ? '#22c55e' : '#059669';
  const warning = ensureReadableColor(
    colors.yellow || colors.brightYellow,
    surfaceRgb,
    isDark,
    isDark ? '#f59e0b' : '#b45309'
  );
  const danger = ensureReadableColor(
    colors.red || colors.brightRed,
    surfaceRgb,
    isDark,
    isDark ? '#ef4444' : '#dc2626'
  );

  return {
    bg: toHex(bgRgb),
    chassis: toHex(chassisRgb),
    recessed: toHex(recessedRgb),
    surface: toHex(surfaceRgb),
    surfaceElevated: toHex(surfaceElevatedRgb),
    border: toHex(borderRgb),
    bezelLight: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(255, 255, 255, 0.65)',
    bezelDark: isDark ? toHex(hairlineRgb) : 'rgba(0, 0, 0, 0.12)',
    hairline: toHex(hairlineRgb),
    ledOff: toHex(ledOffRgb),
    text: toHex(fgRgb),
    textMuted: toHex(textMutedRgb),
    accent: toHex(accentRgb),
    accentText,
    success,
    warning,
    danger,
    isDark,
    preset: fallbackPreset,
  };
}

export const AppThemeContext = createContext<AppPalette>(DEFAULT_PALETTE);

export function useAppTheme(): AppPalette {
  return useContext(AppThemeContext);
}
