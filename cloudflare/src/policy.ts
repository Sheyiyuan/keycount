import type {
  AccessPolicy,
  LayoutId,
  PolicyEndpoint,
  PublicMode,
  RangePreset,
} from "../../web/src/shared/types";
import type { Env } from "./env";

const VALID_MODES = new Set<PublicMode>(["open", "restricted", "private"]);
const VALID_ENDPOINTS = new Set<PolicyEndpoint>(["stats", "devices", "days", "compare", "embed"]);
const VALID_RANGES = new Set<RangePreset>(["today", "7d", "30d", "all"]);
const VALID_LAYOUTS = new Set<LayoutId>(["full", "98", "tkl", "75", "60"]);

export function defaultPolicy(): AccessPolicy {
  return {
    public_mode: "open",
    allowed_endpoints: ["stats", "devices", "days", "compare", "embed"],
    allowed_ranges: ["today", "7d", "30d", "all"],
    allow_single_day: true,
    allow_custom_range: true,
    include_daily_trend: true,
    allowed_layouts: [],
    device_allowlist: [],
    device_denylist: [],
    ip_allowlist: [],
    ip_denylist: [],
  };
}

export function normalizePolicy(raw: unknown): AccessPolicy {
  const def = defaultPolicy();
  if (!raw || typeof raw !== "object") return def;
  const obj = raw as Record<string, unknown>;

  const mode =
    typeof obj.public_mode === "string" && VALID_MODES.has(obj.public_mode as PublicMode)
      ? (obj.public_mode as PublicMode)
      : def.public_mode;

  const strList = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.map((x) => String(x).trim()).filter(Boolean)
      : [];

  return {
    public_mode: mode,
    allowed_endpoints: Array.isArray(obj.allowed_endpoints)
      ? strList(obj.allowed_endpoints).filter((e): e is PolicyEndpoint =>
          VALID_ENDPOINTS.has(e as PolicyEndpoint)
        )
      : def.allowed_endpoints,
    allowed_ranges: Array.isArray(obj.allowed_ranges)
      ? strList(obj.allowed_ranges).filter((r): r is RangePreset =>
          VALID_RANGES.has(r as RangePreset)
        )
      : def.allowed_ranges,
    allow_single_day:
      typeof obj.allow_single_day === "boolean" ? obj.allow_single_day : def.allow_single_day,
    allow_custom_range:
      typeof obj.allow_custom_range === "boolean"
        ? obj.allow_custom_range
        : def.allow_custom_range,
    include_daily_trend:
      typeof obj.include_daily_trend === "boolean"
        ? obj.include_daily_trend
        : def.include_daily_trend,
    allowed_layouts: Array.isArray(obj.allowed_layouts)
      ? strList(obj.allowed_layouts).filter((l): l is LayoutId =>
          VALID_LAYOUTS.has(l as LayoutId)
        )
      : def.allowed_layouts,
    device_allowlist: strList(obj.device_allowlist),
    device_denylist: strList(obj.device_denylist),
    ip_allowlist: strList(obj.ip_allowlist),
    ip_denylist: strList(obj.ip_denylist),
  };
}

export async function loadPolicy(env: Env): Promise<AccessPolicy> {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'access_policy'"
    ).first<{ value: string }>();
    if (!row?.value) return defaultPolicy();
    return normalizePolicy(JSON.parse(row.value));
  } catch {
    return defaultPolicy();
  }
}

export async function savePolicy(env: Env, policy: AccessPolicy): Promise<AccessPolicy> {
  const clean = normalizePolicy(policy);
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('access_policy', ?1)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
    .bind(JSON.stringify(clean))
    .run();
  return clean;
}

export function getClientIp(request: Request): string {
  return (
    request.headers.get("CF-Connecting-IP")?.trim() ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

export function checkPublicAccess(
  policy: AccessPolicy,
  authenticated: boolean,
  clientIp: string,
  endpoint: PolicyEndpoint
): string | null {
  if (authenticated) return null;
  if (policy.ip_denylist.includes(clientIp)) {
    return "access denied by IP policy";
  }
  if (policy.ip_allowlist.length > 0 && !policy.ip_allowlist.includes(clientIp)) {
    return "access denied by IP policy";
  }
  if (policy.public_mode === "private") {
    return "hub is private; bearer token required";
  }
  if (policy.public_mode === "restricted" && !policy.allowed_endpoints.includes(endpoint)) {
    return `endpoint '${endpoint}' is restricted by access policy`;
  }
  return null;
}

export function checkRangeAccess(
  policy: AccessPolicy,
  authenticated: boolean,
  url: URL
): string | null {
  if (authenticated || policy.public_mode === "open") return null;
  const day = url.searchParams.get("day")?.trim() || "";
  const from = url.searchParams.get("from")?.trim() || "";
  const to = url.searchParams.get("to")?.trim() || "";
  const range = (url.searchParams.get("range")?.trim() || "today") as RangePreset;

  if (day && !policy.allow_single_day) {
    return "single-day queries are disabled by access policy";
  }
  if ((from || to) && !policy.allow_custom_range) {
    return "custom date range queries are disabled by access policy";
  }
  if (!day && !from && !to && !policy.allowed_ranges.includes(range)) {
    return `range '${range}' is not allowed by access policy`;
  }
  return null;
}

export function isDeviceAllowed(
  policy: AccessPolicy,
  authenticated: boolean,
  deviceId: string
): boolean {
  if (authenticated || policy.public_mode === "open") return true;
  if (policy.device_denylist.includes(deviceId)) return false;
  if (policy.device_allowlist.length > 0 && !policy.device_allowlist.includes(deviceId)) {
    return false;
  }
  return true;
}

export function isLayoutAllowed(
  policy: AccessPolicy,
  authenticated: boolean,
  layout: string
): boolean {
  if (authenticated || policy.public_mode === "open" || policy.allowed_layouts.length === 0) {
    return true;
  }
  return policy.allowed_layouts.includes(layout as LayoutId);
}
