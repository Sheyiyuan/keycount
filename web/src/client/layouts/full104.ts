import { mainAlphaBlock, numpadBlock, tklFunctionAndNav } from "./shared";
import type { KeyboardLayout } from "./types";

export const FULL_104_LAYOUT: KeyboardLayout = {
  id: "full",
  name: "104 键 (全键盘)",
  width: 22.5,
  height: 6.25,
  keys: [...tklFunctionAndNav(), ...mainAlphaBlock(1.25), ...numpadBlock(18.5, 1.25)],
};
