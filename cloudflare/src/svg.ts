import {
  PALETTES,
  isPaletteId,
  luminance,
  normalizeHeat,
  samplePalette,
} from "../../web/src/client/data/palettes";
import {
  DEFAULT_LAYOUT_ID,
  LAYOUTS,
  isLayoutId,
} from "../../web/src/client/layouts/index";
import type { KeyCounts, LayoutId, PaletteId, ScaleMode } from "../../web/src/shared/types";

export interface HeatmapSvgOptions {
  title: string;
  subtitle: string;
  total: number;
  counts: KeyCounts;
  layout?: string | null;
  palette?: string | null;
  scale?: string | null;
  theme?: string | null;
}

function escapeXml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2).replace(/0$/, "")}k`;
  return String(n);
}

export function renderHeatmapSvg(opts: HeatmapSvgOptions): string {
  const layoutId: LayoutId =
    opts.layout && isLayoutId(opts.layout) ? opts.layout : DEFAULT_LAYOUT_ID;
  const palette: PaletteId =
    opts.palette && isPaletteId(opts.palette) ? opts.palette : "ember";
  const scale: ScaleMode =
    opts.scale === "linear" || opts.scale === "sqrt" ? opts.scale : "log";
  const isLight = opts.theme === "light";

  const layout = LAYOUTS[layoutId];
  const u = 42;
  const gap = 4;
  const padX = 20;
  const headerH = 44;
  const footerH = 26;
  const boardPad = 12;

  const boardW = Math.round(layout.width * u + boardPad * 2);
  const boardH = Math.round(layout.height * u + boardPad * 2);
  const svgW = boardW + padX * 2;
  const svgH = headerH + boardH + footerH + 16;

  const bg = isLight ? "#f8fafc" : "#0b0e14";
  const cardBorder = isLight ? "#cbd5e1" : "#252f42";
  const boardBg = isLight ? "#e2e8f0" : "#111622";
  const idleFill = isLight ? "#ffffff" : "#1e2636";
  const idleStroke = isLight ? "#cbd5e1" : "#2c374d";
  const idleText = isLight ? "#334155" : "#cbd5e1";
  const titleColor = isLight ? "#0f172a" : "#e6ecf5";
  const mutedColor = isLight ? "#64748b" : "#8b98b1";

  let max = 0;
  for (const n of Object.values(opts.counts)) {
    if (n > max) max = n;
  }

  const keyRects = layout.keys
    .map((key) => {
      const val = Number(opts.counts[String(key.code)] || 0);
      const x = padX + boardPad + key.x * u;
      const y = headerH + boardPad + key.y * u;
      const w = key.w * u - gap;
      const h = key.h * u - gap;

      let fill = idleFill;
      let stroke = idleStroke;
      let textColor = idleText;
      if (val > 0 && max > 0) {
        const t = normalizeHeat(val, max, scale);
        const rgb = samplePalette(0.14 + t * 0.86, palette);
        fill = `rgb(${rgb.r},${rgb.g},${rgb.b})`;
        stroke = `rgb(${Math.min(255, rgb.r + 28)},${Math.min(255, rgb.g + 28)},${Math.min(255, rgb.b + 28)})`;
        textColor = luminance(rgb) > 0.62 ? "#0b0e14" : "#f8fafc";
      }

      const countSvg =
        val > 0
          ? `<text x="${(x + w - 5).toFixed(1)}" y="${(y + h - 5).toFixed(1)}" text-anchor="end" font-size="9" font-weight="600" fill="${textColor}" opacity="0.88">${escapeXml(formatCompact(val))}</text>`
          : "";

      return `<g>
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1"/>
        <text x="${(x + 6).toFixed(1)}" y="${(y + 14).toFixed(1)}" font-size="10" font-weight="600" fill="${textColor}">${escapeXml(key.label)}</text>
        ${countSvg}
      </g>`;
    })
    .join("");

  const stops = PALETTES[palette]
    .map(
      ([r, g, b], i, arr) =>
        `<stop offset="${Math.round((i / (arr.length - 1)) * 100)}%" stop-color="rgb(${r},${g},${b})"/>`
    )
    .join("");

  const legendW = 140;
  const legendX = svgW - padX - legendW - 36;
  const legendY = headerH + boardH + 14;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="${escapeXml(opts.title)}">
  <defs>
    <linearGradient id="heatGrad" x1="0%" y1="0%" x2="100%" y2="0%">${stops}</linearGradient>
  </defs>
  <rect x="0.5" y="0.5" width="${svgW - 1}" height="${svgH - 1}" rx="14" fill="${bg}" stroke="${cardBorder}"/>
  <text x="${padX}" y="27" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="15" font-weight="700" fill="${titleColor}">${escapeXml(opts.title)}</text>
  <text x="${svgW - padX}" y="27" text-anchor="end" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="12" fill="${mutedColor}">${escapeXml(opts.subtitle)} · ${escapeXml(opts.total.toLocaleString("en-US"))} presses</text>
  <rect x="${padX}" y="${headerH}" width="${boardW}" height="${boardH}" rx="12" fill="${boardBg}" stroke="${cardBorder}"/>
  <g font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif">${keyRects}</g>
  <text x="${padX}" y="${legendY + 9}" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="10" fill="${mutedColor}">Keycount · ${escapeXml(layout.name)}</text>
  <text x="${legendX - 8}" y="${legendY + 9}" text-anchor="end" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="10" fill="${mutedColor}">0</text>
  <rect x="${legendX}" y="${legendY + 1}" width="${legendW}" height="8" rx="4" fill="url(#heatGrad)"/>
  <text x="${legendX + legendW + 6}" y="${legendY + 9}" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="10" fill="${mutedColor}">${escapeXml(formatCompact(max))}</text>
</svg>`;
}

export function renderBadgeSvg(label: string, value: string, accent = "#f97316"): string {
  const leftW = Math.max(54, label.length * 7 + 16);
  const rightW = Math.max(46, value.length * 7 + 16);
  const totalW = leftW + rightW;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="20" role="img" aria-label="${escapeXml(label)}: ${escapeXml(value)}">
  <clipPath id="r"><rect width="${totalW}" height="20" rx="4" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${leftW}" height="20" fill="#1e293b"/>
    <rect x="${leftW}" width="${rightW}" height="20" fill="${escapeXml(accent)}"/>
  </g>
  <g fill="#f8fafc" text-anchor="middle" font-family="Verdana, Geneva, DejaVu Sans, sans-serif" font-size="11">
    <text x="${(leftW / 2).toFixed(1)}" y="14">${escapeXml(label)}</text>
    <text x="${(leftW + rightW / 2).toFixed(1)}" y="14" font-weight="700">${escapeXml(value)}</text>
  </g>
</svg>`;
}
