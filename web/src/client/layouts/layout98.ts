import { mainAlphaRowsTop3, numpadBlock } from "./shared";
import { row, type KeyboardLayout } from "./types";

// 98-key (1800 Compact / FC980M style) layout:
// - Compact F-row + 4 nav keys above numpad (Del, Home, PgUp, PgDn)
// - 1.75u RShift + sunken arrow cluster + 1u Numpad 0
export const LAYOUT_98: KeyboardLayout = {
  id: "98",
  name: "98 键配列",
  width: 19.5,
  height: 6.25,
  keys: [
    // Row 0: Esc + F1..F12 + 4 nav keys aligned above numpad (x = 15.5..19.5)
    ...row(0, [
      { code: 1, label: "Esc" },
      0.5,
      { code: 59, label: "F1" },
      { code: 60, label: "F2" },
      { code: 61, label: "F3" },
      { code: 62, label: "F4" },
      0.5,
      { code: 63, label: "F5" },
      { code: 64, label: "F6" },
      { code: 65, label: "F7" },
      { code: 66, label: "F8" },
      0.5,
      { code: 67, label: "F9" },
      { code: 68, label: "F10" },
      { code: 87, label: "F11" },
      { code: 88, label: "F12" },
      1.0,
      { code: 111, label: "Del" },
      { code: 102, label: "Home" },
      { code: 104, label: "PgUp" },
      { code: 109, label: "PgDn" },
    ]),

    // Rows 1..3: standard alpha block (x = 0..15.0)
    ...mainAlphaRowsTop3(1.25),

    // Row 4: 1.75u RShift + 0.25u gap + Up arrow (x = 14.25..15.25)
    ...row(4.25, [
      { code: 42, label: "Shift", w: 2.25 },
      { code: 44, label: "Z" },
      { code: 45, label: "X" },
      { code: 46, label: "C" },
      { code: 47, label: "V" },
      { code: 48, label: "B" },
      { code: 49, label: "N" },
      { code: 50, label: "M" },
      { code: 51, label: ",", sub: "<" },
      { code: 52, label: ".", sub: ">" },
      { code: 53, label: "/", sub: "?" },
      { code: 54, label: "Shift", w: 1.75 },
      0.25,
      { code: 103, label: "↑" },
    ]),

    // Row 5: bottom modifiers (3x 1u right of Space) + Left/Down/Right arrows (x = 13.25..16.25)
    ...row(5.25, [
      { code: 29, label: "Ctrl", w: 1.25 },
      { code: 125, label: "Super", w: 1.25 },
      { code: 56, label: "Alt", w: 1.25 },
      { code: 57, label: "Space", w: 6.25 },
      { code: 100, label: "Alt" },
      { code: 126, label: "Super" },
      { code: 97, label: "Ctrl" },
      0.25,
      { code: 105, label: "←" },
      { code: 108, label: "↓" },
      { code: 106, label: "→" },
    ]),

    // Numpad (x = 15.5..19.5) with 1u 0 at x = 16.5 so it clears the Right arrow
    ...numpadBlock(15.5, 1.25, true),
  ],
};
