import { row, type KeySpec } from "./types";

export function mainAlphaRowsTop3(yOffset: number): KeySpec[] {
  return [
    ...row(yOffset + 0, [
      { code: 41, label: "`", sub: "~" },
      { code: 2, label: "1", sub: "!" },
      { code: 3, label: "2", sub: "@" },
      { code: 4, label: "3", sub: "#" },
      { code: 5, label: "4", sub: "$" },
      { code: 6, label: "5", sub: "%" },
      { code: 7, label: "6", sub: "^" },
      { code: 8, label: "7", sub: "&" },
      { code: 9, label: "8", sub: "*" },
      { code: 10, label: "9", sub: "(" },
      { code: 11, label: "0", sub: ")" },
      { code: 12, label: "-", sub: "_" },
      { code: 13, label: "=", sub: "+" },
      { code: 14, label: "Bksp", w: 2 },
    ]),
    ...row(yOffset + 1, [
      { code: 15, label: "Tab", w: 1.5 },
      { code: 16, label: "Q" },
      { code: 17, label: "W" },
      { code: 18, label: "E" },
      { code: 19, label: "R" },
      { code: 20, label: "T" },
      { code: 21, label: "Y" },
      { code: 22, label: "U" },
      { code: 23, label: "I" },
      { code: 24, label: "O" },
      { code: 25, label: "P" },
      { code: 26, label: "[", sub: "{" },
      { code: 27, label: "]", sub: "}" },
      { code: 43, label: "\\", sub: "|", w: 1.5 },
    ]),
    ...row(yOffset + 2, [
      { code: 58, label: "Caps", w: 1.75 },
      { code: 30, label: "A" },
      { code: 31, label: "S" },
      { code: 32, label: "D" },
      { code: 33, label: "F" },
      { code: 34, label: "G" },
      { code: 35, label: "H" },
      { code: 36, label: "J" },
      { code: 37, label: "K" },
      { code: 38, label: "L" },
      { code: 39, label: ";", sub: ":" },
      { code: 40, label: "'", sub: '"' },
      { code: 28, label: "Enter", w: 2.25 },
    ]),
  ];
}

export function mainAlphaBlock(yOffset: number): KeySpec[] {
  return [
    ...mainAlphaRowsTop3(yOffset),
    ...row(yOffset + 3, [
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
      { code: 54, label: "Shift", w: 2.75 },
    ]),
    ...row(yOffset + 4, [
      { code: 29, label: "Ctrl", w: 1.25 },
      { code: 125, label: "Super", w: 1.25 },
      { code: 56, label: "Alt", w: 1.25 },
      { code: 57, label: "Space", w: 6.25 },
      { code: 100, label: "Alt", w: 1.25 },
      { code: 126, label: "Super", w: 1.25 },
      { code: 127, label: "Menu", w: 1.25 },
      { code: 97, label: "Ctrl", w: 1.25 },
    ]),
  ];
}

export function tklFunctionAndNav(): KeySpec[] {
  const navX = 15.25;
  return [
    ...row(0, [
      { code: 1, label: "Esc" },
      1,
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
    ]),
    ...row(
      0,
      [
        { code: 99, label: "PrtSc" },
        { code: 70, label: "ScrLk" },
        { code: 119, label: "Pause" },
      ],
      navX
    ),
    ...row(
      1.25,
      [
        { code: 110, label: "Ins" },
        { code: 102, label: "Home" },
        { code: 104, label: "PgUp" },
      ],
      navX
    ),
    ...row(
      2.25,
      [
        { code: 111, label: "Del" },
        { code: 107, label: "End" },
        { code: 109, label: "PgDn" },
      ],
      navX
    ),
    ...row(4.25, [1, { code: 103, label: "↑" }], navX),
    ...row(
      5.25,
      [
        { code: 105, label: "←" },
        { code: 108, label: "↓" },
        { code: 106, label: "→" },
      ],
      navX
    ),
  ];
}

export function numpadBlock(startX: number, yOffset: number, compactZero = false): KeySpec[] {
  return [
    ...row(
      yOffset + 0,
      [
        { code: 69, label: "Num" },
        { code: 98, label: "/" },
        { code: 55, label: "*" },
        { code: 74, label: "-" },
      ],
      startX
    ),
    ...row(
      yOffset + 1,
      [
        { code: 71, label: "7" },
        { code: 72, label: "8" },
        { code: 73, label: "9" },
        { code: 78, label: "+", h: 2 },
      ],
      startX
    ),
    ...row(
      yOffset + 2,
      [
        { code: 75, label: "4" },
        { code: 76, label: "5" },
        { code: 77, label: "6" },
      ],
      startX
    ),
    ...row(
      yOffset + 3,
      [
        { code: 79, label: "1" },
        { code: 80, label: "2" },
        { code: 81, label: "3" },
        { code: 96, label: "Ent", h: 2 },
      ],
      startX
    ),
    ...row(
      yOffset + 4,
      compactZero
        ? [1, { code: 82, label: "0" }, { code: 83, label: "." }]
        : [{ code: 82, label: "0", w: 2 }, { code: 83, label: "." }],
      startX
    ),
  ];
}
