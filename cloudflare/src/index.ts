import type {
  CompareResponse,
  CompareSide,
  DailyTotal,
  DaysResponse,
  DeviceRecord,
  HubStatusResponse,
  KeyCounts,
  StatsResponse,
} from "../../web/src/shared/types";
import type { Env } from "./env";
import {
  checkPublicAccess,
  checkRangeAccess,
  getClientIp,
  isDeviceAllowed,
  isLayoutAllowed,
  loadPolicy,
  savePolicy,
} from "./policy";
import { renderBadgeSvg, renderHeatmapSvg } from "./svg";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_LAYOUTS = new Set(["full", "98", "tkl", "75", "60"]);

interface SyncRequestBody {
  device?: { id?: string; name?: string; layout?: string };
  days?: Array<{ day?: string; counts?: Record<string, unknown> }>;
}

function todayForOffset(offsetMinutesRaw?: string): string {
  const offsetMin = Number(offsetMinutesRaw || "480");
  const safeOffset = Number.isFinite(offsetMin) ? offsetMin : 0;
  const shifted = new Date(Date.now() + safeOffset * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftDate(dayStr: string, deltaDays: number): string {
  const [y, m, d] = dayStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function sanitizeCounts(raw: unknown): KeyCounts {
  const out: KeyCounts = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const code = Number(k);
    const n = Number(v);
    if (Number.isInteger(code) && code > 0 && code < 256 && Number.isFinite(n) && n > 0) {
      out[String(code)] = Math.floor(n);
    }
  }
  return out;
}

function sumCounts(counts: KeyCounts): number {
  let total = 0;
  for (const n of Object.values(counts)) total += n;
  return total;
}

function mergeCounts(target: KeyCounts, src: KeyCounts): void {
  for (const [k, v] of Object.entries(src)) {
    target[k] = (target[k] || 0) + v;
  }
}

function corsHeaders(env: Env): Record<string, string> {
  const origin = env.CORS_ORIGIN?.trim() || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function jsonResponse(env: Env, status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(env),
    },
  });
}

function isBearerAuthenticated(request: Request, env: Env): boolean {
  const expected = env.HUB_TOKEN?.trim() || "";
  if (!expected) return false;
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const token = auth.slice("Bearer ".length);
  if (token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) {
    diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function checkAuth(request: Request, env: Env): boolean {
  const expected = env.HUB_TOKEN?.trim() || "";
  if (!expected) return true;
  return isBearerAuthenticated(request, env);
}

function resolveDateBounds(
  url: URL,
  today: string
): { range: string; from: string | null; to: string | null } {
  const singleDay = url.searchParams.get("day");
  if (singleDay && DAY_RE.test(singleDay)) {
    return { range: "day", from: singleDay, to: singleDay };
  }
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  if (fromParam && toParam && DAY_RE.test(fromParam) && DAY_RE.test(toParam)) {
    const [a, b] = fromParam <= toParam ? [fromParam, toParam] : [toParam, fromParam];
    return { range: "custom", from: a, to: b };
  }
  const range = url.searchParams.get("range") || "today";
  if (range === "7d") return { range: "7d", from: shiftDate(today, -6), to: today };
  if (range === "30d") return { range: "30d", from: shiftDate(today, -29), to: today };
  if (range === "all") return { range: "all", from: null, to: null };
  return { range: "today", from: today, to: today };
}

async function listDevices(env: Env): Promise<DeviceRecord[]> {
  const { results } = await env.DB.prepare(
    `SELECT d.id, d.name, d.layout, d.last_seen_at,
            COALESCE(SUM(c.total), 0) AS total_presses,
            COUNT(c.day) AS days_count
     FROM devices d
     LEFT JOIN daily_counts c ON c.device_id = d.id
     GROUP BY d.id
     ORDER BY d.last_seen_at DESC, d.name ASC`
  ).all<DeviceRecord>();
  return results.map((r) => ({
    ...r,
    total_presses: Number(r.total_presses || 0),
    days_count: Number(r.days_count || 0),
  }));
}

async function getDeviceById(env: Env, id: string): Promise<DeviceRecord | null> {
  const row = await env.DB.prepare(
    `SELECT d.id, d.name, d.layout, d.last_seen_at,
            COALESCE(SUM(c.total), 0) AS total_presses,
            COUNT(c.day) AS days_count
     FROM devices d
     LEFT JOIN daily_counts c ON c.device_id = d.id
     WHERE d.id = ?1
     GROUP BY d.id`
  )
    .bind(id)
    .first<DeviceRecord>();
  if (!row) return null;
  return {
    ...row,
    total_presses: Number(row.total_presses || 0),
    days_count: Number(row.days_count || 0),
  };
}

async function queryStats(
  env: Env,
  deviceId: string | null,
  bounds: { range: string; from: string | null; to: string | null },
  today: string
): Promise<StatsResponse> {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (deviceId) {
    where.push(`device_id = ?${binds.length + 1}`);
    binds.push(deviceId);
  }
  if (bounds.from && bounds.to) {
    where.push(`day >= ?${binds.length + 1} AND day <= ?${binds.length + 2}`);
    binds.push(bounds.from, bounds.to);
  }

  const sql = `SELECT day, counts_json, total FROM daily_counts ${
    where.length ? `WHERE ${where.join(" AND ")}` : ""
  } ORDER BY day ASC`;

  const { results } = await env.DB.prepare(sql)
    .bind(...binds)
    .all<{ day: string; counts_json: string; total: number }>();

  const counts: KeyCounts = {};
  const dailyMap = new Map<string, number>();

  for (const row of results) {
    try {
      const parsed = sanitizeCounts(JSON.parse(row.counts_json));
      mergeCounts(counts, parsed);
    } catch {
      // ignore corrupted row
    }
    dailyMap.set(row.day, (dailyMap.get(row.day) || 0) + Number(row.total || 0));
  }

  const daily: DailyTotal[] = [...dailyMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, total]) => ({ day, total }));

  const from = bounds.from || daily[0]?.day || today;
  const to = bounds.to || daily[daily.length - 1]?.day || today;

  return {
    device_id: deviceId,
    range: bounds.range,
    from,
    to,
    today,
    days_count: daily.length,
    total: sumCounts(counts),
    counts,
    daily,
  };
}

function formatCompactBadge(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const url = new URL(request.url);
    const today = todayForOffset(env.TZ_OFFSET_MINUTES);

    try {
      // --- API routes ---
      if (url.pathname === "/api/status" && request.method === "GET") {
        const [devRow, dayRow, policy] = await Promise.all([
          env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first<{ n: number }>(),
          env.DB.prepare("SELECT COUNT(DISTINCT day) AS n FROM daily_counts").first<{ n: number }>(),
          loadPolicy(env),
        ]);
        const payload: HubStatusResponse = {
          ok: true,
          devices_count: Number(devRow?.n || 0),
          days_count: Number(dayRow?.n || 0),
          today,
          auth_required: Boolean(env.HUB_TOKEN?.trim()),
          authenticated: isBearerAuthenticated(request, env),
          policy,
        };
        return jsonResponse(env, 200, payload);
      }

      if (url.pathname === "/api/admin/policy" && request.method === "GET") {
        if (!checkAuth(request, env)) {
          return jsonResponse(env, 401, { error: "unauthorized" });
        }
        return jsonResponse(env, 200, await loadPolicy(env));
      }

      if (url.pathname === "/api/admin/policy" && request.method === "PUT") {
        if (!checkAuth(request, env)) {
          return jsonResponse(env, 401, { error: "unauthorized" });
        }
        const body = await request.json();
        return jsonResponse(env, 200, await savePolicy(env, body as never));
      }

      if (url.pathname === "/api/v1/sync" && request.method === "POST") {
        if (!checkAuth(request, env)) {
          return jsonResponse(env, 401, { error: "unauthorized" });
        }
        const body = (await request.json()) as SyncRequestBody;
        const id = body.device?.id?.trim() || "";
        const name = body.device?.name?.trim() || "";
        const layout = VALID_LAYOUTS.has(body.device?.layout || "")
          ? (body.device?.layout as string)
          : "full";
        if (!id || !name) {
          return jsonResponse(env, 400, { error: "missing device.id or device.name" });
        }

        const now = new Date().toISOString();
        const stmts = [
          env.DB.prepare(
            `INSERT INTO devices (id, name, layout, manual_override, last_seen_at, created_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?4)
             ON CONFLICT(id) DO UPDATE SET
               name = CASE WHEN devices.manual_override = 0 THEN excluded.name ELSE devices.name END,
               layout = CASE WHEN devices.manual_override = 0 THEN excluded.layout ELSE devices.layout END,
               last_seen_at = excluded.last_seen_at`
          ).bind(id, name, layout, now),
        ];

        let syncedDays = 0;
        for (const item of body.days || []) {
          if (!item.day || !DAY_RE.test(item.day)) continue;
          const counts = sanitizeCounts(item.counts);
          const total = sumCounts(counts);
          stmts.push(
            env.DB.prepare(
              `INSERT INTO daily_counts (device_id, day, counts_json, total, updated_at)
               VALUES (?1, ?2, ?3, ?4, ?5)
               ON CONFLICT(device_id, day) DO UPDATE SET
                 counts_json = excluded.counts_json,
                 total = excluded.total,
                 updated_at = excluded.updated_at`
            ).bind(id, item.day, JSON.stringify(counts), total, now)
          );
          syncedDays += 1;
        }

        await env.DB.batch(stmts);
        return jsonResponse(env, 200, { ok: true, device_id: id, synced_days: syncedDays });
      }

      if (url.pathname === "/api/devices" && request.method === "GET") {
        const authenticated = isBearerAuthenticated(request, env);
        const policy = await loadPolicy(env);
        const denied = checkPublicAccess(policy, authenticated, getClientIp(request), "devices");
        if (denied) return jsonResponse(env, 403, { error: denied });

        const devices = (await listDevices(env)).filter((d) =>
          isDeviceAllowed(policy, authenticated, d.id)
        );
        return jsonResponse(env, 200, devices);
      }

      if (url.pathname.startsWith("/api/devices/") && request.method === "PATCH") {
        if (!checkAuth(request, env)) {
          return jsonResponse(env, 401, { error: "unauthorized" });
        }
        const id = decodeURIComponent(url.pathname.slice("/api/devices/".length));
        const existing = await getDeviceById(env, id);
        if (!existing) {
          return jsonResponse(env, 404, { error: "device_not_found" });
        }
        const patch = (await request.json()) as { name?: string; layout?: string };
        const nextName = patch.name?.trim() || existing.name;
        const nextLayout = patch.layout?.trim() || existing.layout;
        if (!VALID_LAYOUTS.has(nextLayout)) {
          return jsonResponse(env, 400, { error: "invalid_layout" });
        }
        await env.DB.prepare(
          "UPDATE devices SET name = ?1, layout = ?2, manual_override = 1 WHERE id = ?3"
        )
          .bind(nextName, nextLayout, id)
          .run();
        const updated = await getDeviceById(env, id);
        return jsonResponse(env, 200, updated);
      }

      if (url.pathname === "/api/days" && request.method === "GET") {
        const authenticated = isBearerAuthenticated(request, env);
        const policy = await loadPolicy(env);
        const denied = checkPublicAccess(policy, authenticated, getClientIp(request), "days");
        if (denied) return jsonResponse(env, 403, { error: denied });

        const dev = url.searchParams.get("device_id") || url.searchParams.get("device");
        const deviceId = dev && dev !== "all" ? dev : null;
        if (deviceId && !isDeviceAllowed(policy, authenticated, deviceId)) {
          return jsonResponse(env, 403, { error: "device is not allowed by access policy" });
        }
        const { results } = deviceId
          ? await env.DB.prepare(
              "SELECT DISTINCT day FROM daily_counts WHERE device_id = ?1 ORDER BY day DESC"
            )
              .bind(deviceId)
              .all<{ day: string }>()
          : await env.DB.prepare("SELECT DISTINCT day FROM daily_counts ORDER BY day DESC").all<{
              day: string;
            }>();
        const payload: DaysResponse = {
          days: results.map((r) => r.day),
          today,
        };
        return jsonResponse(env, 200, payload);
      }

      if (url.pathname === "/api/stats" && request.method === "GET") {
        const authenticated = isBearerAuthenticated(request, env);
        const policy = await loadPolicy(env);
        const denied =
          checkPublicAccess(policy, authenticated, getClientIp(request), "stats") ||
          checkRangeAccess(policy, authenticated, url);
        if (denied) return jsonResponse(env, 403, { error: denied });

        const dev = url.searchParams.get("device_id") || url.searchParams.get("device");
        const deviceId = dev && dev !== "all" ? dev : null;
        if (deviceId && !isDeviceAllowed(policy, authenticated, deviceId)) {
          return jsonResponse(env, 403, { error: "device is not allowed by access policy" });
        }
        const bounds = resolveDateBounds(url, today);
        const stats = await queryStats(env, deviceId, bounds, today);
        if (!authenticated && policy.public_mode === "restricted" && !policy.include_daily_trend) {
          stats.daily = [];
        }
        return jsonResponse(env, 200, stats);
      }

      if (url.pathname === "/api/compare" && request.method === "GET") {
        const authenticated = isBearerAuthenticated(request, env);
        const policy = await loadPolicy(env);
        const denied =
          checkPublicAccess(policy, authenticated, getClientIp(request), "compare") ||
          checkRangeAccess(policy, authenticated, url);
        if (denied) return jsonResponse(env, 403, { error: denied });

        const aId = url.searchParams.get("a") || "";
        const bId = url.searchParams.get("b") || "";
        if (!aId || !bId) {
          return jsonResponse(env, 400, { error: "missing a or b query param" });
        }
        if (
          !isDeviceAllowed(policy, authenticated, aId) ||
          !isDeviceAllowed(policy, authenticated, bId)
        ) {
          return jsonResponse(env, 403, { error: "device is not allowed by access policy" });
        }
        const [devA, devB] = await Promise.all([getDeviceById(env, aId), getDeviceById(env, bId)]);
        if (!devA || !devB) {
          return jsonResponse(env, 404, { error: "device_not_found" });
        }
        const bounds = resolveDateBounds(url, today);
        const [statsA, statsB] = await Promise.all([
          queryStats(env, aId, bounds, today),
          queryStats(env, bId, bounds, today),
        ]);
        const hideDaily =
          !authenticated && policy.public_mode === "restricted" && !policy.include_daily_trend;
        const sideA: CompareSide = {
          device: devA,
          days_count: statsA.days_count,
          total: statsA.total,
          counts: statsA.counts,
          daily: hideDaily ? [] : statsA.daily,
        };
        const sideB: CompareSide = {
          device: devB,
          days_count: statsB.days_count,
          total: statsB.total,
          counts: statsB.counts,
          daily: hideDaily ? [] : statsB.daily,
        };
        const payload: CompareResponse = {
          range: bounds.range,
          from: bounds.from || (statsA.from <= statsB.from ? statsA.from : statsB.from),
          to: bounds.to || (statsA.to >= statsB.to ? statsA.to : statsB.to),
          a: sideA,
          b: sideB,
        };
        return jsonResponse(env, 200, payload);
      }

      // --- Blog Embed SVG routes ---
      if (url.pathname === "/embed/heatmap.svg" && request.method === "GET") {
        const authenticated = isBearerAuthenticated(request, env);
        const policy = await loadPolicy(env);
        const denied =
          checkPublicAccess(policy, authenticated, getClientIp(request), "embed") ||
          checkRangeAccess(policy, authenticated, url);
        if (denied) return jsonResponse(env, 403, { error: denied });

        const devParam = url.searchParams.get("device_id") || url.searchParams.get("device");
        const deviceId = devParam && devParam !== "all" ? devParam : null;
        if (deviceId && !isDeviceAllowed(policy, authenticated, deviceId)) {
          return jsonResponse(env, 403, { error: "device is not allowed by access policy" });
        }

        const requestedLayout = url.searchParams.get("layout");
        if (requestedLayout && !isLayoutAllowed(policy, authenticated, requestedLayout)) {
          return jsonResponse(env, 403, { error: `layout '${requestedLayout}' is not allowed` });
        }

        const bounds = resolveDateBounds(url, today);
        const [stats, dev] = await Promise.all([
          queryStats(env, deviceId, bounds, today),
          deviceId ? getDeviceById(env, deviceId) : Promise.resolve(null),
        ]);

        const title =
          url.searchParams.get("title") ||
          (dev ? `${dev.name} · Keyboard Heatmap` : "Keyboard Heatmap");
        const subtitle =
          stats.from === stats.to ? stats.from : `${stats.from} ~ ${stats.to}`;
        const defaultLayout =
          policy.allowed_layouts.length > 0 && !authenticated && policy.public_mode === "restricted"
            ? policy.allowed_layouts[0]
            : dev?.layout || "full";
        const layout = requestedLayout || defaultLayout;

        const svg = renderHeatmapSvg({
          title,
          subtitle,
          total: stats.total,
          counts: stats.counts,
          layout,
          palette: url.searchParams.get("palette"),
          scale: url.searchParams.get("scale"),
          theme: url.searchParams.get("theme"),
        });

        return new Response(svg, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": "public, max-age=300",
            ...corsHeaders(env),
          },
        });
      }

      if (url.pathname === "/embed/badge.svg" && request.method === "GET") {
        const authenticated = isBearerAuthenticated(request, env);
        const policy = await loadPolicy(env);
        const denied =
          checkPublicAccess(policy, authenticated, getClientIp(request), "embed") ||
          checkRangeAccess(policy, authenticated, url);
        if (denied) return jsonResponse(env, 403, { error: denied });

        const devParam = url.searchParams.get("device_id") || url.searchParams.get("device");
        const deviceId = devParam && devParam !== "all" ? devParam : null;
        if (deviceId && !isDeviceAllowed(policy, authenticated, deviceId)) {
          return jsonResponse(env, 403, { error: "device is not allowed by access policy" });
        }
        const bounds = resolveDateBounds(url, today);
        const stats = await queryStats(env, deviceId, bounds, today);
        const label = url.searchParams.get("label") || `Keystrokes (${bounds.range})`;
        const svg = renderBadgeSvg(label, formatCompactBadge(stats.total));
        return new Response(svg, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": "public, max-age=300",
            ...corsHeaders(env),
          },
        });
      }

      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/embed/")) {
        return jsonResponse(env, 404, { error: "not_found" });
      }

      // --- Static Web App Assets ---
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return new Response("Keycount Cloudflare Hub", { status: 200 });
    } catch (err) {
      return jsonResponse(env, 500, {
        error: "internal_error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
};
