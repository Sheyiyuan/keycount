import { mainAlphaBlock, tklFunctionAndNav } from "./shared";
import type { KeyboardLayout } from "./types";

export const TKL_87_LAYOUT: KeyboardLayout = {
  id: "tkl",
  name: "87 键 (TKL)",
  width: 18.25,
  height: 6.25,
  keys: [...tklFunctionAndNav(), ...mainAlphaBlock(1.25)],
};
