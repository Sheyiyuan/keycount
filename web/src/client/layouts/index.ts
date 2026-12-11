import type { LayoutId } from "../../shared/types";
import { ANSI_60_LAYOUT } from "./ansi60";
import { COMPACT_75_LAYOUT } from "./compact75";
import { FULL_104_LAYOUT } from "./full104";
import { LAYOUT_98 } from "./layout98";
import { TKL_87_LAYOUT } from "./tkl87";
import type { KeyboardLayout } from "./types";

export type { KeySpec, KeyboardLayout } from "./types";

export const DEFAULT_LAYOUT_ID: LayoutId = "full";

export const LAYOUT_LIST: readonly KeyboardLayout[] = [
  FULL_104_LAYOUT,
  LAYOUT_98,
  TKL_87_LAYOUT,
  COMPACT_75_LAYOUT,
  ANSI_60_LAYOUT,
];

export const LAYOUTS: Readonly<Record<LayoutId, KeyboardLayout>> = {
  full: FULL_104_LAYOUT,
  "98": LAYOUT_98,
  tkl: TKL_87_LAYOUT,
  "75": COMPACT_75_LAYOUT,
  "60": ANSI_60_LAYOUT,
};

export function isLayoutId(value: string): value is LayoutId {
  return value in LAYOUTS;
}
