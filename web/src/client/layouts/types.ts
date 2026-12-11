import type { LayoutId } from "../../shared/types";

export interface KeySpec {
  code: number;
  label: string;
  sub?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface KeyDef {
  code: number;
  label: string;
  sub?: string;
  w?: number;
  h?: number;
}

export type RowItem = KeyDef | number;

export interface KeyboardLayout {
  id: LayoutId;
  name: string;
  width: number;
  height: number;
  keys: KeySpec[];
}

export function row(y: number, items: RowItem[], startX = 0): KeySpec[] {
  let x = startX;
  const out: KeySpec[] = [];
  for (const item of items) {
    if (typeof item === "number") {
      x += item;
      continue;
    }
    const w = item.w ?? 1;
    const h = item.h ?? 1;
    out.push({
      code: item.code,
      label: item.label,
      sub: item.sub,
      x,
      y,
      w,
      h,
    });
    x += w;
  }
  return out;
}
