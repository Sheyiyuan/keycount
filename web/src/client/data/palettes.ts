import type { PaletteId, ScaleMode } from "../../shared/types";

export type RgbTuple = readonly [number, number, number];

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

// Harmonious, single-hue / analogous studio palettes (no harsh rainbow jumps)
export const PALETTES: Readonly<Record<PaletteId, readonly RgbTuple[]>> = {
  ember: [
    [29, 32, 39],
    [54, 37, 30],
    [104, 52, 28],
    [168, 72, 26],
    [224, 108, 42],
    [247, 173, 94],
  ],
  github: [
    [25, 31, 38],
    [14, 68, 41],
    [0, 109, 50],
    [38, 166, 65],
    [57, 211, 83],
    [142, 238, 152],
  ],
  indigo: [
    [26, 30, 41],
    [34, 46, 78],
    [45, 72, 134],
    [59, 114, 214],
    [96, 165, 250],
    [174, 214, 255],
  ],
  rose: [
    [30, 27, 34],
    [62, 31, 48],
    [114, 36, 72],
    [176, 42, 98],
    [228, 78, 136],
    [249, 156, 192],
  ],
};

export function isPaletteId(value: string): value is PaletteId {
  return value in PALETTES;
}

export function normalizeHeat(value: number, max: number, scale: ScaleMode): number {
  if (!value || !max) return 0;
  if (scale === "linear") return value / max;
  if (scale === "sqrt") return Math.sqrt(value) / Math.sqrt(max);
  return Math.log1p(value) / Math.log1p(max);
}

export function samplePalette(t: number, paletteName: PaletteId): RgbColor {
  const stops = PALETTES[paletteName] || PALETTES.ember;
  const clamped = Math.max(0, Math.min(1, t));
  const pos = clamped * (stops.length - 1);
  const idx = Math.floor(pos);
  const next = Math.min(stops.length - 1, idx + 1);
  const frac = pos - idx;
  return {
    r: Math.round(stops[idx][0] + (stops[next][0] - stops[idx][0]) * frac),
    g: Math.round(stops[idx][1] + (stops[next][1] - stops[idx][1]) * frac),
    b: Math.round(stops[idx][2] + (stops[next][2] - stops[idx][2]) * frac),
  };
}

export function luminance({ r, g, b }: RgbColor): number {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
