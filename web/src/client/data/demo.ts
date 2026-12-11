import type { DailyTotal, DeviceRecord, KeyCounts } from "../../shared/types";

export const DEMO_DEVICES: readonly DeviceRecord[] = [
  {
    id: "demo-desktop",
    name: "主力台式机",
    layout: "full",
    last_seen_at: "2026-12-10T11:20:00Z",
    total_presses: 41250,
    days_count: 7,
  },
  {
    id: "demo-laptop",
    name: "公司 98 键盘",
    layout: "98",
    last_seen_at: "2026-12-10T10:55:00Z",
    total_presses: 28940,
    days_count: 5,
  },
];

export const DEMO_COUNTS: Readonly<KeyCounts> = {
  "1": 185,
  "2": 210, "3": 195, "4": 170, "5": 140, "6": 115, "7": 108, "8": 126, "9": 154, "10": 190, "11": 230,
  "12": 290, "13": 245, "14": 1840,
  "15": 620, "16": 130, "17": 540, "18": 2280, "19": 1390, "20": 1620, "21": 420, "22": 810, "23": 1580, "24": 1490, "25": 590, "26": 190, "27": 188, "43": 95,
  "58": 310, "30": 1760, "31": 1420, "32": 1110, "33": 680, "34": 540, "35": 920, "36": 1350, "37": 1180, "38": 1060, "39": 460, "40": 320, "28": 1690,
  "42": 1540, "44": 145, "45": 230, "46": 980, "47": 490, "48": 360, "49": 1480, "50": 710, "51": 520, "52": 640, "53": 410, "54": 480,
  "29": 1290, "125": 240, "56": 430, "57": 3420, "100": 120, "97": 85,
  "103": 610, "108": 680, "105": 490, "106": 520,
  "111": 210, "102": 75, "107": 82, "104": 64, "109": 71,
  "59": 18, "60": 42, "63": 56, "87": 14, "88": 65,
  "69": 15, "98": 44, "55": 36, "74": 82, "78": 135, "96": 310,
  "71": 112, "72": 128, "73": 104,
  "75": 146, "76": 164, "77": 132,
  "79": 215, "80": 198, "81": 176,
  "82": 360, "83": 142,
  "114": 38, "115": 44, "113": 12,
};

export const DEMO_COUNTS_LAPTOP: Readonly<KeyCounts> = {
  "1": 420,
  "2": 180, "3": 210, "4": 160, "5": 155, "6": 90, "7": 95, "8": 140, "9": 185, "10": 260, "11": 280,
  "12": 410, "13": 330, "14": 2150,
  "15": 890, "16": 95, "17": 360, "18": 1940, "19": 1240, "20": 1480, "21": 390, "22": 760, "23": 1420, "24": 1310, "25": 680, "26": 420, "27": 415, "43": 160,
  "58": 580, "30": 1390, "31": 1290, "32": 1040, "33": 740, "34": 490, "35": 1180, "36": 1890, "37": 1760, "38": 1420, "39": 620, "40": 380, "28": 1920,
  "42": 1680, "44": 120, "45": 280, "46": 1120, "47": 540, "48": 320, "49": 1290, "50": 690, "51": 490, "52": 720, "53": 510, "54": 390,
  "29": 1840, "125": 310, "56": 520, "57": 2980, "100": 260, "97": 110,
  "103": 420, "108": 460, "105": 350, "106": 380,
  "111": 340, "102": 120, "104": 95, "109": 110,
  "79": 85, "80": 92, "81": 74, "82": 190, "96": 145,
};

export const DEMO_DAILY_DESKTOP: readonly DailyTotal[] = [
  { day: "2026-12-04", total: 5120 },
  { day: "2026-12-05", total: 6430 },
  { day: "2026-12-06", total: 3890 },
  { day: "2026-12-07", total: 7210 },
  { day: "2026-12-08", total: 6840 },
  { day: "2026-12-09", total: 5980 },
  { day: "2026-12-10", total: 5780 },
];

export const DEMO_DAILY_LAPTOP: readonly DailyTotal[] = [
  { day: "2026-12-06", total: 4920 },
  { day: "2026-12-07", total: 6340 },
  { day: "2026-12-08", total: 6150 },
  { day: "2026-12-09", total: 5890 },
  { day: "2026-12-10", total: 5640 },
];

export function getDemoCountsForDevice(deviceId: string | null): KeyCounts {
  if (deviceId === "demo-desktop") return { ...DEMO_COUNTS };
  if (deviceId === "demo-laptop") return { ...DEMO_COUNTS_LAPTOP };
  const merged: KeyCounts = { ...DEMO_COUNTS };
  for (const [k, v] of Object.entries(DEMO_COUNTS_LAPTOP)) {
    merged[k] = (merged[k] || 0) + v;
  }
  return merged;
}

export function getDemoDailyForDevice(deviceId: string | null): DailyTotal[] {
  if (deviceId === "demo-desktop") return [...DEMO_DAILY_DESKTOP];
  if (deviceId === "demo-laptop") return [...DEMO_DAILY_LAPTOP];
  const map = new Map<string, number>();
  for (const p of [...DEMO_DAILY_DESKTOP, ...DEMO_DAILY_LAPTOP]) {
    map.set(p.day, (map.get(p.day) || 0) + p.total);
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, total]) => ({ day, total }));
}
