export type KeyCounts = Record<string, number>;

export type RangePreset = "today" | "7d" | "30d" | "all";
export type ScaleMode = "log" | "sqrt" | "linear";
export type PaletteId = "ember" | "github" | "indigo" | "rose";
export type LayoutId = "full" | "98" | "tkl" | "75" | "60";
export type ViewMode = "single" | "compare";

export type PublicMode = "open" | "restricted" | "private";
export type PolicyEndpoint = "stats" | "devices" | "days" | "compare" | "embed";

export interface AccessPolicy {
  public_mode: PublicMode;
  allowed_endpoints: PolicyEndpoint[];
  allowed_ranges: RangePreset[];
  allow_single_day: boolean;
  allow_custom_range: boolean;
  include_daily_trend: boolean;
  allowed_layouts: LayoutId[];
  device_allowlist: string[];
  device_denylist: string[];
  ip_allowlist: string[];
  ip_denylist: string[];
}

export interface HubStatusResponse {
  ok: boolean;
  devices_count: number;
  days_count: number;
  today: string;
  auth_required: boolean;
  authenticated: boolean;
  policy: AccessPolicy;
}

export interface DeviceRecord {
  id: string;
  name: string;
  layout: string;
  last_seen_at: string | null;
  total_presses: number;
  days_count: number;
}

export interface DaysResponse {
  days: string[];
  today: string;
}

export interface DailyTotal {
  day: string;
  total: number;
}

export interface StatsResponse {
  device_id: string | null;
  range: string;
  from: string;
  to: string;
  today: string;
  days_count: number;
  total: number;
  counts: KeyCounts;
  daily: DailyTotal[];
}

export interface CompareSide {
  device: DeviceRecord;
  days_count: number;
  total: number;
  counts: KeyCounts;
  daily: DailyTotal[];
}

export interface CompareResponse {
  range: string;
  from: string;
  to: string;
  a: CompareSide;
  b: CompareSide;
}
