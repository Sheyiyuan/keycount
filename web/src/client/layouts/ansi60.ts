import { mainAlphaBlock } from "./shared";
import type { KeyboardLayout } from "./types";

export const ANSI_60_LAYOUT: KeyboardLayout = {
  id: "60",
  name: "60% ANSI",
  width: 15,
  height: 5,
  keys: [
    { code: 1, label: "Esc", x: 0, y: 0, w: 1, h: 1 },
    ...mainAlphaBlock(0).filter((k) => k.code !== 41),
  ],
};
