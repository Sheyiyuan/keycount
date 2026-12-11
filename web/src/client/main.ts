import "./style.css";
import type {
  AccessPolicy,
  CompareResponse,
  CompareSide,
  DailyTotal,
  DaysResponse,
  DeviceRecord,
  HubStatusResponse,
  KeyCounts,
  LayoutId,
  PaletteId,
  RangePreset,
  ScaleMode,
  StatsResponse,
  ViewMode,
} from "../shared/types";
import {
  DEMO_DEVICES,
  getDemoCountsForDevice,
  getDemoDailyForDevice,
} from "./data/demo";
import {
  LEFT_HAND_CODES,
  MODIFIER_CODES,
  RIGHT_HAND_CODES,
  getEvdevName,
  getKeyDisplayName,
} from "./data/evdev";
import { PALETTES, isPaletteId, luminance, normalizeHeat, samplePalette } from "./data/palettes";
import { DateRangeCalendar } from "./ui/calendar";
import { CustomDropdown } from "./ui/dropdown";
import { PolicyModal } from "./ui/policyModal";
import {
  DEFAULT_LAYOUT_ID,
  LAYOUTS,
  LAYOUT_LIST,
  isLayoutId,
  type KeyboardLayout,
} from "./layouts/index";

interface KeyDomRef {
  el: HTMLDivElement;
  countEl: HTMLSpanElement;
}

interface AppState {
  mode: ViewMode;
  range: RangePreset;
  customFrom: string;
  customTo: string;
  deviceId: string; // "all" or device UUID
  compareA: string;
  compareB: string;
  layout: LayoutId;
  scale: ScaleMode;
  palette: PaletteId;
  demo: boolean;
  hubOnline: boolean;
  authRequired: boolean;
  authenticated: boolean;
  policy: AccessPolicy;
  devices: DeviceRecord[];
  today: string;
  from: string;
  to: string;
  daysCount: number;
  counts: KeyCounts;
  daily: DailyTotal[];
  compareData: CompareResponse | null;
  keyEls: Map<string, KeyDomRef>;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

function readStoredLayout(): LayoutId {
  const raw = localStorage.getItem("keycount.layout");
  return raw && isLayoutId(raw) ? raw : DEFAULT_LAYOUT_ID;
}

function readStoredScale(): ScaleMode {
  const raw = localStorage.getItem("keycount.scale");
  return raw === "linear" || raw === "sqrt" || raw === "log" ? raw : "log";
}

function readStoredPalette(): PaletteId {
  const raw = localStorage.getItem("keycount.palette");
  return raw && isPaletteId(raw) ? raw : "ember";
}

const DEFAULT_POLICY: AccessPolicy = {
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

const state: AppState = {
  mode: "single",
  range: "today",
  customFrom: "",
  customTo: "",
  deviceId: "all",
  compareA: "",
  compareB: "",
  layout: readStoredLayout(),
  scale: readStoredScale(),
  palette: readStoredPalette(),
  demo: false,
  hubOnline: false,
  authRequired: false,
  authenticated: false,
  policy: { ...DEFAULT_POLICY },
  devices: [],
  today: "",
  from: "",
  to: "",
  daysCount: 0,
  counts: {},
  daily: [],
  compareData: null,
  keyEls: new Map(),
};

const els = {
  statusBadge: getEl<HTMLSpanElement>("status-badge"),
  statusText: getEl<HTMLSpanElement>("status-text"),
  rangeSubtitle: getEl<HTMLParagraphElement>("range-subtitle"),
  modeControls: getEl<HTMLDivElement>("mode-controls"),
  rangeControls: getEl<HTMLDivElement>("range-controls"),
  calendarHost: getEl<HTMLDivElement>("calendar-host"),
  scaleControls: getEl<HTMLDivElement>("scale-controls"),
  paletteSelect: getEl<HTMLSelectElement>("palette-select"),
  demoToggle: getEl<HTMLButtonElement>("demo-toggle"),
  policyBtn: getEl<HTMLButtonElement>("policy-btn"),

  singleToolbar: getEl<HTMLElement>("single-toolbar"),
  compareToolbar: getEl<HTMLElement>("compare-toolbar"),
  deviceSelect: getEl<HTMLSelectElement>("device-select"),
  layoutSelect: getEl<HTMLSelectElement>("layout-select"),
  editDeviceBtn: getEl<HTMLButtonElement>("edit-device-btn"),
  refreshBtn: getEl<HTMLButtonElement>("refresh-btn"),

  compareASelect: getEl<HTMLSelectElement>("compare-a-select"),
  compareBSelect: getEl<HTMLSelectElement>("compare-b-select"),
  compareRefreshBtn: getEl<HTMLButtonElement>("compare-refresh-btn"),

  editDevicePanel: getEl<HTMLElement>("edit-device-panel"),
  editDeviceName: getEl<HTMLInputElement>("edit-device-name"),
  editDeviceLayout: getEl<HTMLSelectElement>("edit-device-layout"),
  saveDeviceBtn: getEl<HTMLButtonElement>("save-device-btn"),
  cancelDeviceBtn: getEl<HTMLButtonElement>("cancel-device-btn"),

  singleView: getEl<HTMLDivElement>("single-view"),
  compareView: getEl<HTMLDivElement>("compare-view"),

  emptyBanner: getEl<HTMLDivElement>("empty-banner"),
  emptyBannerText: getEl<HTMLSpanElement>("empty-banner-text"),
  bannerDemoBtn: getEl<HTMLButtonElement>("banner-demo-btn"),
  keyboard: getEl<HTMLDivElement>("keyboard"),
  legendBar: getEl<HTMLDivElement>("legend-bar"),
  legendMax: getEl<HTMLSpanElement>("legend-max"),
  statTotal: getEl<HTMLDivElement>("stat-total"),
  statDays: getEl<HTMLDivElement>("stat-days"),
  statTopKey: getEl<HTMLDivElement>("stat-top-key"),
  statTopSub: getEl<HTMLDivElement>("stat-top-sub"),
  statUnique: getEl<HTMLDivElement>("stat-unique"),
  statMod: getEl<HTMLDivElement>("stat-mod"),
  statHandsText: getEl<HTMLDivElement>("stat-hands-text"),
  handLeft: getEl<HTMLDivElement>("hand-left"),
  handRight: getEl<HTMLDivElement>("hand-right"),
  trendCard: getEl<HTMLElement>("trend-card"),
  trendChart: getEl<HTMLDivElement>("trend-chart"),
  topList: getEl<HTMLDivElement>("top-list"),
  extraList: getEl<HTMLDivElement>("extra-list"),

  compareEmpty: getEl<HTMLDivElement>("compare-empty"),
  compareDemoBtn: getEl<HTMLButtonElement>("compare-demo-btn"),
  compareATitle: getEl<HTMLElement>("compare-a-title"),
  compareALayoutTag: getEl<HTMLSpanElement>("compare-a-layout-tag"),
  compareASummary: getEl<HTMLDivElement>("compare-a-summary"),
  keyboardA: getEl<HTMLDivElement>("keyboard-a"),
  compareBTitle: getEl<HTMLElement>("compare-b-title"),
  compareBLayoutTag: getEl<HTMLSpanElement>("compare-b-layout-tag"),
  compareBSummary: getEl<HTMLDivElement>("compare-b-summary"),
  keyboardB: getEl<HTMLDivElement>("keyboard-b"),
  compareDiffList: getEl<HTMLDivElement>("compare-diff-list"),

  tooltip: getEl<HTMLDivElement>("tooltip"),
};

function paletteGradientCss(id: string): string | undefined {
  if (!isPaletteId(id)) return undefined;
  const stops = PALETTES[id];
  const a = stops[1];
  const b = stops[stops.length - 2];
  const c = stops[stops.length - 1];
  return `linear-gradient(135deg, rgb(${a[0]},${a[1]},${a[2]}), rgb(${b[0]},${b[1]},${b[2]}), rgb(${c[0]},${c[1]},${c[2]}))`;
}

const dropdowns = {
  palette: new CustomDropdown(els.paletteSelect, (v) => {
    const swatch = paletteGradientCss(v);
    return swatch ? { swatch } : undefined;
  }),
  device: new CustomDropdown(els.deviceSelect),
  layout: new CustomDropdown(els.layoutSelect),
  compareA: new CustomDropdown(els.compareASelect),
  compareB: new CustomDropdown(els.compareBSelect),
  editLayout: new CustomDropdown(els.editDeviceLayout),
};
for (const dd of Object.values(dropdowns)) {
  dd.bindGlobalClose();
}

const calendar = new DateRangeCalendar(els.calendarHost, {
  onSelect: (sel) => {
    if (sel) {
      state.customFrom = sel.from;
      state.customTo = sel.to;
    } else {
      state.customFrom = "";
      state.customTo = "";
    }
    for (const b of els.rangeControls.querySelectorAll<HTMLButtonElement>("button")) {
      b.classList.toggle("active", !state.customFrom && b.dataset.range === state.range);
    }
    if (state.mode === "compare") void fetchCompare();
    else void fetchStats();
  },
});

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2).replace(/0$/, "")}k`;
  return String(n);
}

function formatNumber(n: number): string {
  return Number(n || 0).toLocaleString("en-US");
}

function getSortedEntries(counts: Readonly<KeyCounts>): [string, number][] {
  return Object.entries(counts)
    .map(([code, n]): [string, number] => [String(code), Number(n)])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
}

function getActiveDevices(): readonly DeviceRecord[] {
  return state.demo ? DEMO_DEVICES : state.devices;
}

function getAuthToken(): string {
  return sessionStorage.getItem("keycount.hub.token") || "";
}

function setAuthToken(token: string): void {
  if (token) sessionStorage.setItem("keycount.hub.token", token);
  else sessionStorage.removeItem("keycount.hub.token");
}

function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getAuthToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(url, { ...init, headers });
}

function isRestrictedPublic(): boolean {
  return !state.demo && !state.authenticated && state.policy.public_mode !== "open";
}

function getAllowedLayouts(): readonly KeyboardLayout[] {
  if (!isRestrictedPublic() || state.policy.allowed_layouts.length === 0) {
    return LAYOUT_LIST;
  }
  const allowed = LAYOUT_LIST.filter((l) => state.policy.allowed_layouts.includes(l.id));
  return allowed.length > 0 ? allowed : LAYOUT_LIST;
}

const policyModal = new PolicyModal({
  getToken: getAuthToken,
  setToken: setAuthToken,
  onAuthChange: async () => {
    await refreshActiveData();
  },
  onSavePolicy: async (policy) => {
    const res = await apiFetch("/api/admin/policy", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(policy),
    });
    if (res.status === 401) throw new Error("Token 无效，请先输入正确的 HUB_TOKEN");
    if (!res.ok) throw new Error("策略保存失败");
    await refreshActiveData();
  },
});

function populateLayoutSelects(): void {
  const visibleLayouts = getAllowedLayouts();
  els.layoutSelect.innerHTML = "";
  for (const layout of visibleLayouts) {
    const opt = document.createElement("option");
    opt.value = layout.id;
    opt.textContent = layout.name;
    els.layoutSelect.appendChild(opt);
  }
  if (!visibleLayouts.some((l) => l.id === state.layout)) {
    state.layout = visibleLayouts[0].id;
  }
  els.layoutSelect.value = state.layout;

  els.editDeviceLayout.innerHTML = "";
  for (const layout of LAYOUT_LIST) {
    const opt = document.createElement("option");
    opt.value = layout.id;
    opt.textContent = layout.name;
    els.editDeviceLayout.appendChild(opt);
  }

  dropdowns.layout.sync();
  dropdowns.editLayout.sync();
}

function applyPolicyToControls(): void {
  const restricted = isRestrictedPublic();
  const p = state.policy;

  // Mode toggle (Compare)
  const canCompare = !restricted || (p.public_mode === "restricted" && p.allowed_endpoints.includes("compare"));
  const compareBtn = els.modeControls.querySelector<HTMLButtonElement>('button[data-mode="compare"]');
  compareBtn?.classList.toggle("hidden", !canCompare);
  if (!canCompare && state.mode === "compare") {
    state.mode = "single";
    for (const b of els.modeControls.querySelectorAll<HTMLButtonElement>("button")) {
      b.classList.toggle("active", b.dataset.mode === "single");
    }
  }

  // Range preset buttons
  for (const b of els.rangeControls.querySelectorAll<HTMLButtonElement>("button[data-range]")) {
    const r = b.dataset.range as RangePreset;
    const ok = !restricted || (p.public_mode === "restricted" && p.allowed_ranges.includes(r));
    b.classList.toggle("hidden", !ok);
  }
  if (restricted && p.public_mode === "restricted" && p.allowed_ranges.length > 0) {
    if (!p.allowed_ranges.includes(state.range)) {
      state.range = p.allowed_ranges[0];
    }
    if (state.customFrom && state.customTo) {
      const isSingle = state.customFrom === state.customTo;
      if ((isSingle && !p.allow_single_day) || (!isSingle && !p.allow_custom_range)) {
        state.customFrom = "";
        state.customTo = "";
        calendar.clearExternal();
      }
    }
    for (const b of els.rangeControls.querySelectorAll<HTMLButtonElement>("button[data-range]")) {
      b.classList.toggle("active", !state.customFrom && b.dataset.range === state.range);
    }
  }

  // Calendar visibility
  const canCalendar = !restricted || (p.public_mode === "restricted" && (p.allow_single_day || p.allow_custom_range));
  els.calendarHost.classList.toggle("hidden", !canCalendar);

  // Device selector visibility
  const canDevices = !restricted || (p.public_mode === "restricted" && p.allowed_endpoints.includes("devices"));
  els.deviceSelect.closest(".cselect")?.classList.toggle("hidden", !canDevices);
  if (!canDevices) {
    state.deviceId = "all";
  }

  // Layout options
  populateLayoutSelects();

  // Policy button label
  els.policyBtn.textContent = state.authenticated ? "权限 · 已解锁" : "权限";
  els.policyBtn.classList.toggle("active", state.authenticated);
}

function populateDeviceSelects(): void {
  const devices = getActiveDevices();

  els.deviceSelect.innerHTML = `<option value="all">全部设备汇总 (${devices.length})</option>`;
  for (const d of devices) {
    const opt = document.createElement("option");
    opt.value = d.id;
    const layoutName = isLayoutId(d.layout) ? LAYOUTS[d.layout].name : d.layout;
    opt.textContent = `${d.name} · ${layoutName}`;
    els.deviceSelect.appendChild(opt);
  }
  if (state.deviceId !== "all" && !devices.some((d) => d.id === state.deviceId)) {
    state.deviceId = "all";
  }
  els.deviceSelect.value = state.deviceId;

  for (const select of [els.compareASelect, els.compareBSelect]) {
    select.innerHTML = "";
    for (const d of devices) {
      const opt = document.createElement("option");
      opt.value = d.id;
      opt.textContent = `${d.name} (${d.layout})`;
      select.appendChild(opt);
    }
  }
  if (devices.length >= 2) {
    if (!devices.some((d) => d.id === state.compareA)) state.compareA = devices[0].id;
    if (!devices.some((d) => d.id === state.compareB) || state.compareB === state.compareA) {
      state.compareB = devices.find((d) => d.id !== state.compareA)?.id || devices[1].id;
    }
    els.compareASelect.value = state.compareA;
    els.compareBSelect.value = state.compareB;
  } else {
    state.compareA = devices[0]?.id || "";
    state.compareB = "";
  }

  els.editDeviceBtn.classList.toggle(
    "hidden",
    state.demo || state.deviceId === "all" || state.mode !== "single"
  );
  dropdowns.device.sync();
  dropdowns.compareA.sync();
  dropdowns.compareB.sync();
}

function computeUnitSize(container: HTMLElement, layout: KeyboardLayout): number {
  const parentWidth = container.parentElement?.clientWidth || 1000;
  const stageWidth = Math.max(320, parentWidth - 40);
  const ideal = Math.floor(stageWidth / layout.width);
  return Math.max(32, Math.min(56, ideal));
}

function renderKeyboardInto(
  container: HTMLDivElement,
  layoutId: LayoutId,
  counts: Readonly<KeyCounts>,
  customMax?: number
): Map<string, KeyDomRef> {
  const layout = LAYOUTS[layoutId] || LAYOUTS[DEFAULT_LAYOUT_ID];
  const u = computeUnitSize(container, layout);
  const gap = Math.max(4, Math.round(u * 0.09));
  const pad = 14;

  const entries = getSortedEntries(counts);
  const max = customMax ?? (entries.length > 0 ? entries[0][1] : 0);

  container.innerHTML = "";
  container.style.width = `${Math.round(layout.width * u + pad * 2)}px`;
  container.style.height = `${Math.round(layout.height * u + pad * 2)}px`;
  const map = new Map<string, KeyDomRef>();

  for (const key of layout.keys) {
    const el = document.createElement("div");
    el.className = "keycap";
    el.dataset.code = String(key.code);
    el.style.left = `${Math.round(pad + key.x * u)}px`;
    el.style.top = `${Math.round(pad + key.y * u)}px`;
    el.style.width = `${Math.round(key.w * u - gap)}px`;
    el.style.height = `${Math.round(key.h * u - gap)}px`;

    const top = document.createElement("div");
    top.className = "key-top";

    const label = document.createElement("span");
    label.className = key.w <= 1 && key.label.length >= 3 ? "key-label key-label-sm" : "key-label";
    label.textContent = key.label;
    top.appendChild(label);

    if (key.sub) {
      const sub = document.createElement("span");
      sub.className = "key-sub";
      sub.textContent = key.sub;
      top.appendChild(sub);
    }

    const countEl = document.createElement("span");
    countEl.className = "key-count";

    const val = Number(counts[String(key.code)] || 0);
    if (val > 0 && max > 0) {
      const t = normalizeHeat(val, max, state.scale);
      const rgb = samplePalette(0.16 + t * 0.84, state.palette);
      const light = luminance(rgb) > 0.58;
      el.style.backgroundColor = `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
      el.style.borderColor = light
        ? "rgba(255, 255, 255, 0.28)"
        : "rgba(255, 255, 255, 0.14)";
      el.style.color = light ? "#111318" : "#f4f6fa";
      el.style.boxShadow =
        "0 2px 0 rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.14)";
      countEl.textContent = formatCompact(val);
    }

    el.appendChild(top);
    el.appendChild(countEl);

    el.addEventListener("mouseenter", (e) => showTooltip(key.code, counts, e));
    el.addEventListener("mousemove", moveTooltip);
    el.addEventListener("mouseleave", hideTooltip);

    container.appendChild(el);
    map.set(String(key.code), { el, countEl });
  }

  return map;
}

function renderLegendGradient(max: number): void {
  const stops = PALETTES[state.palette] || PALETTES.ember;
  const css = stops.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`).join(", ");
  els.legendBar.style.background = `linear-gradient(90deg, ${css})`;
  els.legendMax.textContent = formatNumber(max);
}

function renderTrend(daily: readonly DailyTotal[]): void {
  if (daily.length <= 1) {
    els.trendCard.classList.add("hidden");
    return;
  }
  els.trendCard.classList.remove("hidden");
  const max = Math.max(1, ...daily.map((d) => d.total));
  els.trendChart.innerHTML = daily
    .map((d) => {
      const pct = Math.max(4, Math.round((d.total / max) * 100));
      const shortDay = d.day.slice(5);
      return `
        <div class="trend-col" title="${d.day}: ${formatNumber(d.total)} 次">
          <div class="trend-bar" style="height:${pct}%"></div>
          <span class="trend-day">${shortDay}</span>
        </div>
      `;
    })
    .join("");
}

function renderSingleView(): void {
  const counts = state.demo
    ? getDemoCountsForDevice(state.deviceId === "all" ? null : state.deviceId)
    : state.counts;
  const daily = state.demo
    ? getDemoDailyForDevice(state.deviceId === "all" ? null : state.deviceId)
    : state.daily;

  const entries = getSortedEntries(counts);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  const max = entries.length > 0 ? entries[0][1] : 0;

  state.keyEls = renderKeyboardInto(els.keyboard, state.layout, counts, max);
  renderLegendGradient(max);
  renderTrend(daily);

  els.statTotal.textContent = formatNumber(total);
  els.statDays.textContent = state.demo
    ? `${daily.length} 天示例数据`
    : `${state.daysCount} 天有记录`;

  if (entries.length > 0) {
    const [topCode, topCount] = entries[0];
    const pct = total > 0 ? ((topCount / total) * 100).toFixed(1) : "0.0";
    els.statTopKey.textContent = getKeyDisplayName(topCode);
    els.statTopSub.textContent = `${formatNumber(topCount)} 次 (${pct}%)`;
  } else {
    els.statTopKey.textContent = "—";
    els.statTopSub.textContent = "暂无击键记录";
  }

  let modCount = 0;
  let leftCount = 0;
  let rightCount = 0;
  for (const [code, n] of entries) {
    const num = Number(code);
    if (MODIFIER_CODES.has(num)) modCount += n;
    if (LEFT_HAND_CODES.has(num)) leftCount += n;
    else if (RIGHT_HAND_CODES.has(num)) rightCount += n;
  }

  els.statUnique.textContent = String(entries.length);
  const modPct = total > 0 ? ((modCount / total) * 100).toFixed(1) : "0.0";
  els.statMod.textContent = `修饰键占比 ${modPct}%`;

  const handTotal = leftCount + rightCount;
  if (handTotal > 0) {
    const lp = ((leftCount / handTotal) * 100).toFixed(1);
    const rp = (100 - Number(lp)).toFixed(1);
    els.statHandsText.textContent = `左 ${lp}% · 右 ${rp}%`;
    els.handLeft.style.width = `${lp}%`;
    els.handRight.style.width = `${rp}%`;
  } else {
    els.statHandsText.textContent = "—";
    els.handLeft.style.width = "50%";
    els.handRight.style.width = "50%";
  }

  const top15 = entries.slice(0, 15);
  if (top15.length === 0) {
    els.topList.innerHTML = `<div class="empty-note">暂无按键数据</div>`;
  } else {
    els.topList.innerHTML = top15
      .map(([code, n], idx) => {
        const pct = max > 0 ? (n / max) * 100 : 0;
        const rgb = samplePalette(0.2 + (pct / 100) * 0.8, state.palette);
        return `
          <div class="bar-item">
            <span class="bar-rank">#${idx + 1}</span>
            <span class="bar-name" title="${getEvdevName(code)}">${getKeyDisplayName(code)}</span>
            <div class="bar-track">
              <div class="bar-fill" style="width:${pct.toFixed(1)}%;background:rgb(${rgb.r},${rgb.g},${rgb.b})"></div>
            </div>
            <span class="bar-val">${formatNumber(n)}</span>
          </div>
        `;
      })
      .join("");
  }

  const extras = entries.filter(([code]) => !state.keyEls.has(code));
  if (extras.length === 0) {
    els.extraList.innerHTML = `<div class="empty-note">所有已记录按键均已显示在当前配列中</div>`;
  } else {
    els.extraList.innerHTML = extras
      .map(
        ([code, n]) => `
        <div class="extra-chip" title="${getEvdevName(code)} (#${code})">
          <strong>${getKeyDisplayName(code)}</strong>
          <span>${formatNumber(n)}</span>
        </div>
      `
      )
      .join("");
  }

  const isPrivateLocked = !state.demo && state.hubOnline && !state.authenticated && state.policy.public_mode === "private";
  const showEmpty =
    !state.demo &&
    (!state.hubOnline || isPrivateLocked || (state.devices.length === 0 && total === 0));
  els.emptyBanner.classList.toggle("hidden", !showEmpty);
  if (!state.hubOnline) {
    els.emptyBannerText.innerHTML =
      "未连接到 <code>keycount-hub</code> 中心服务，可先点击右侧预览多设备示例。";
  } else if (isPrivateLocked) {
    els.emptyBannerText.innerHTML =
      "当前 Hub 处于私有模式，请点击右上角「权限」输入 Token 解锁查看。";
  } else {
    els.emptyBannerText.innerHTML =
      "中心服务在线，但尚未收到设备同步数据。请运行 <code>keycount-agent sync</code> 上报或先查看示例。";
  }
}

function buildDemoCompare(): CompareResponse {
  const aDev = DEMO_DEVICES.find((d) => d.id === state.compareA) || DEMO_DEVICES[0];
  const bDev = DEMO_DEVICES.find((d) => d.id === state.compareB) || DEMO_DEVICES[1];
  const aCounts = getDemoCountsForDevice(aDev.id);
  const bCounts = getDemoCountsForDevice(bDev.id);
  const aDaily = getDemoDailyForDevice(aDev.id);
  const bDaily = getDemoDailyForDevice(bDev.id);
  const sum = (c: KeyCounts) => Object.values(c).reduce((acc, n) => acc + n, 0);

  return {
    range: state.range,
    from: "2026-12-04",
    to: "2026-12-10",
    a: { device: aDev, days_count: aDaily.length, total: sum(aCounts), counts: aCounts, daily: aDaily },
    b: { device: bDev, days_count: bDaily.length, total: sum(bCounts), counts: bCounts, daily: bDaily },
  };
}

function renderCompareSide(
  side: CompareSide,
  titleEl: HTMLElement,
  layoutTagEl: HTMLSpanElement,
  summaryEl: HTMLDivElement,
  boardEl: HTMLDivElement
): void {
  const layoutId: LayoutId = isLayoutId(side.device.layout) ? side.device.layout : DEFAULT_LAYOUT_ID;
  titleEl.textContent = side.device.name;
  layoutTagEl.textContent = ` · ${LAYOUTS[layoutId].name}`;
  summaryEl.textContent = `${formatNumber(side.total)} 次 · ${side.days_count} 天`;
  renderKeyboardInto(boardEl, layoutId, side.counts);
}

function renderCompareView(): void {
  const data = state.demo ? buildDemoCompare() : state.compareData;
  const devices = getActiveDevices();

  if (!data || devices.length < 2) {
    els.compareEmpty.classList.remove("hidden");
    els.keyboardA.innerHTML = "";
    els.keyboardB.innerHTML = "";
    els.compareDiffList.innerHTML = `<div class="empty-note">暂无可对比的数据</div>`;
    return;
  }

  els.compareEmpty.classList.add("hidden");
  renderCompareSide(
    data.a,
    els.compareATitle,
    els.compareALayoutTag,
    els.compareASummary,
    els.keyboardA
  );
  renderCompareSide(
    data.b,
    els.compareBTitle,
    els.compareBLayoutTag,
    els.compareBSummary,
    els.keyboardB
  );

  // Top 12 combined keys share comparison
  const allCodes = new Set([...Object.keys(data.a.counts), ...Object.keys(data.b.counts)]);
  const combined = [...allCodes]
    .map((code) => {
      const ca = Number(data.a.counts[code] || 0);
      const cb = Number(data.b.counts[code] || 0);
      const pa = data.a.total > 0 ? (ca / data.a.total) * 100 : 0;
      const pb = data.b.total > 0 ? (cb / data.b.total) * 100 : 0;
      return { code, ca, cb, pa, pb, score: pa + pb };
    })
    .sort((x, y) => y.score - x.score)
    .slice(0, 12);

  const maxPct = Math.max(1, ...combined.flatMap((x) => [x.pa, x.pb]));
  els.compareDiffList.innerHTML = combined
    .map(
      (item) => `
      <div class="diff-item">
        <span class="bar-name" title="${getEvdevName(item.code)}">${getKeyDisplayName(item.code)}</span>
        <div class="diff-bars">
          <div class="diff-track"><div class="diff-fill-a" style="width:${((item.pa / maxPct) * 100).toFixed(1)}%"></div></div>
          <div class="diff-track"><div class="diff-fill-b" style="width:${((item.pb / maxPct) * 100).toFixed(1)}%"></div></div>
        </div>
        <span class="diff-nums">${item.pa.toFixed(1)}% vs ${item.pb.toFixed(1)}%</span>
      </div>
    `
    )
    .join("");
}

function updateStatusUI(): void {
  els.demoToggle.classList.toggle("active", state.demo);
  els.demoToggle.textContent = state.demo ? "退出示例" : "示例数据";

  els.singleToolbar.classList.toggle("hidden", state.mode !== "single");
  els.compareToolbar.classList.toggle("hidden", state.mode !== "compare");
  els.singleView.classList.toggle("hidden", state.mode !== "single");
  els.compareView.classList.toggle("hidden", state.mode !== "compare");
  if (state.mode !== "single") {
    els.editDevicePanel.classList.add("hidden");
  }

  if (state.demo) {
    els.statusBadge.className = "badge badge-demo";
    els.statusText.textContent = "Demo 预览";
    els.rangeSubtitle.textContent = "多设备模拟数据（104 全键盘 vs 98 配列）";
    return;
  }

  if (state.hubOnline) {
    els.statusBadge.className = "badge badge-live";
    els.statusText.textContent = `Hub 在线 · ${state.devices.length} 台设备`;
  } else {
    els.statusBadge.className = "badge badge-offline";
    els.statusText.textContent = "Hub 离线";
  }

  if (state.customFrom && state.customTo) {
    els.rangeSubtitle.textContent =
      state.customFrom === state.customTo
        ? `单日统计：${state.customFrom}`
        : `自定义区间：${state.customFrom} 至 ${state.customTo}`;
  } else if (state.range === "today") {
    els.rangeSubtitle.textContent = `今日按天统计：${state.today || "—"}`;
  } else if (state.from && state.to) {
    els.rangeSubtitle.textContent = `统计区间：${state.from} 至 ${state.to}`;
  }
}

function renderAll(): void {
  populateDeviceSelects();
  updateStatusUI();
  if (state.mode === "single") {
    renderSingleView();
  } else {
    renderCompareView();
  }
}

function showTooltip(code: number, counts: Readonly<KeyCounts>, event: MouseEvent): void {
  const entries = getSortedEntries(counts);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  const val = Number(counts[String(code)] || 0);
  const rankIdx = entries.findIndex(([c]) => c === String(code));
  const pct = total > 0 ? ((val / total) * 100).toFixed(2) : "0.00";

  els.tooltip.innerHTML = `
    <div class="tooltip-title">${getKeyDisplayName(code)}</div>
    <div class="tooltip-meta">${getEvdevName(code)} · code ${code}</div>
    <div class="tooltip-row"><span>击键次数</span><strong>${formatNumber(val)}</strong></div>
    <div class="tooltip-row"><span>占比</span><span>${pct}%</span></div>
    <div class="tooltip-row"><span>排名</span><span>${rankIdx >= 0 ? `#${rankIdx + 1}` : "—"}</span></div>
  `;
  els.tooltip.classList.remove("hidden");
  moveTooltip(event);
}

function moveTooltip(event: MouseEvent): void {
  const pad = 14;
  const rect = els.tooltip.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + rect.width > window.innerWidth - 10) x = event.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 10) y = event.clientY - rect.height - pad;
  els.tooltip.style.left = `${x}px`;
  els.tooltip.style.top = `${y}px`;
}

function hideTooltip(): void {
  els.tooltip.classList.add("hidden");
}

async function fetchStatusAndDevices(): Promise<void> {
  try {
    const statusRes = await apiFetch("/api/status");
    if (!statusRes.ok) throw new Error("hub error");
    const status = (await statusRes.json()) as HubStatusResponse;
    state.hubOnline = Boolean(status.ok);
    state.authRequired = Boolean(status.auth_required);
    state.authenticated = Boolean(status.authenticated);
    state.policy = status.policy || { ...DEFAULT_POLICY };
    state.today = status.today || state.today;
    applyPolicyToControls();

    const canFetchDevices =
      state.authenticated ||
      state.policy.public_mode === "open" ||
      (state.policy.public_mode === "restricted" &&
        state.policy.allowed_endpoints.includes("devices"));

    if (canFetchDevices) {
      const devRes = await apiFetch("/api/devices");
      if (devRes.ok) {
        const devices = (await devRes.json()) as DeviceRecord[];
        state.devices = Array.isArray(devices) ? devices : [];
      } else {
        state.devices = [];
      }
    } else {
      state.devices = [];
    }
  } catch {
    state.hubOnline = false;
    state.devices = [];
  }
}

async function fetchDays(): Promise<void> {
  if (
    !state.authenticated &&
    state.policy.public_mode !== "open" &&
    !(state.policy.public_mode === "restricted" && state.policy.allowed_endpoints.includes("days"))
  ) {
    calendar.setAvailableDays([], state.today);
    return;
  }
  try {
    const params = new URLSearchParams();
    if (state.deviceId !== "all") params.set("device_id", state.deviceId);
    const res = await apiFetch(`/api/days?${params.toString()}`);
    if (!res.ok) return;
    const data = (await res.json()) as DaysResponse;
    state.today = data.today || state.today;
    calendar.setAvailableDays(data.days || [], state.today);
  } catch {
    // ignore
  }
}

function buildRangeParams(): URLSearchParams {
  const params = new URLSearchParams();
  if (state.customFrom && state.customTo) {
    if (state.customFrom === state.customTo) {
      params.set("day", state.customFrom);
    } else {
      params.set("from", state.customFrom);
      params.set("to", state.customTo);
    }
  } else {
    params.set("range", state.range);
  }
  return params;
}

async function fetchStats(): Promise<void> {
  if (state.demo) {
    renderAll();
    return;
  }
  try {
    const params = buildRangeParams();
    if (state.deviceId !== "all") params.set("device_id", state.deviceId);
    const res = await apiFetch(`/api/stats?${params.toString()}`);
    if (!res.ok) throw new Error("stats failed");
    const data = (await res.json()) as StatsResponse;
    state.counts = data.counts || {};
    state.daily = data.daily || [];
    state.today = data.today || state.today;
    state.from = data.from || "";
    state.to = data.to || "";
    state.daysCount = data.days_count || 0;
  } catch {
    state.counts = {};
    state.daily = [];
  }
  renderAll();
}

async function fetchCompare(): Promise<void> {
  if (state.demo) {
    renderAll();
    return;
  }
  if (!state.compareA || !state.compareB) {
    state.compareData = null;
    renderAll();
    return;
  }
  try {
    const params = buildRangeParams();
    params.set("a", state.compareA);
    params.set("b", state.compareB);
    const res = await apiFetch(`/api/compare?${params.toString()}`);
    if (!res.ok) throw new Error("compare failed");
    state.compareData = (await res.json()) as CompareResponse;
    state.from = state.compareData.from;
    state.to = state.compareData.to;
  } catch {
    state.compareData = null;
  }
  renderAll();
}

async function refreshActiveData(): Promise<void> {
  await fetchStatusAndDevices();
  populateDeviceSelects();
  await fetchDays();
  if (state.mode === "single") {
    await fetchStats();
  } else {
    await fetchCompare();
  }
}

async function saveDeviceEdit(): Promise<void> {
  if (state.deviceId === "all") return;
  const name = els.editDeviceName.value.trim();
  const layout = els.editDeviceLayout.value;
  if (!name) return;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (state.authRequired) {
    let token = sessionStorage.getItem("keycount.hub.token") || "";
    if (!token) {
      token = window.prompt("请输入 Hub 管理 Token：") || "";
      if (!token) return;
      sessionStorage.setItem("keycount.hub.token", token);
    }
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`/api/devices/${encodeURIComponent(state.deviceId)}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ name, layout }),
  });

  if (res.status === 401) {
    sessionStorage.removeItem("keycount.hub.token");
    window.alert("Token 无效，请重试。");
    return;
  }
  if (!res.ok) {
    window.alert("保存失败，请检查 Hub 服务日志。");
    return;
  }

  els.editDevicePanel.classList.add("hidden");
  if (isLayoutId(layout)) {
    state.layout = layout;
    els.layoutSelect.value = layout;
    dropdowns.layout.sync();
  }
  await refreshActiveData();
}

function bindEvents(): void {
  els.modeControls.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-mode]");
    if (!btn) return;
    state.mode = btn.dataset.mode as ViewMode;
    for (const b of els.modeControls.querySelectorAll("button")) {
      b.classList.toggle("active", b === btn);
    }
    if (state.mode === "compare") {
      void fetchCompare();
    } else {
      void fetchStats();
    }
  });

  els.rangeControls.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-range]");
    if (!btn) return;
    state.range = btn.dataset.range as RangePreset;
    state.customFrom = "";
    state.customTo = "";
    calendar.clearExternal();
    for (const b of els.rangeControls.querySelectorAll("button")) {
      b.classList.toggle("active", b === btn);
    }
    if (state.mode === "compare") void fetchCompare();
    else void fetchStats();
  });

  els.deviceSelect.addEventListener("change", () => {
    state.deviceId = els.deviceSelect.value;
    els.editDevicePanel.classList.add("hidden");
    const dev = getActiveDevices().find((d) => d.id === state.deviceId);
    if (dev && isLayoutId(dev.layout)) {
      state.layout = dev.layout;
      els.layoutSelect.value = dev.layout;
      dropdowns.layout.sync();
    }
    void fetchDays();
    void fetchStats();
  });

  els.layoutSelect.addEventListener("change", () => {
    const next = els.layoutSelect.value;
    if (!isLayoutId(next)) return;
    state.layout = next;
    localStorage.setItem("keycount.layout", state.layout);
    renderAll();
  });

  els.compareASelect.addEventListener("change", () => {
    state.compareA = els.compareASelect.value;
    void fetchCompare();
  });
  els.compareBSelect.addEventListener("change", () => {
    state.compareB = els.compareBSelect.value;
    void fetchCompare();
  });

  for (const b of els.scaleControls.querySelectorAll<HTMLButtonElement>("button")) {
    b.classList.toggle("active", b.dataset.scale === state.scale);
  }
  els.scaleControls.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-scale]");
    if (!btn) return;
    state.scale = btn.dataset.scale as ScaleMode;
    localStorage.setItem("keycount.scale", state.scale);
    for (const b of els.scaleControls.querySelectorAll("button")) {
      b.classList.toggle("active", b === btn);
    }
    renderAll();
  });

  els.paletteSelect.value = state.palette;
  dropdowns.palette.sync();
  els.paletteSelect.addEventListener("change", () => {
    state.palette = els.paletteSelect.value as PaletteId;
    localStorage.setItem("keycount.palette", state.palette);
    renderAll();
  });

  const enableDemo = () => {
    state.demo = true;
    renderAll();
  };
  els.demoToggle.addEventListener("click", () => {
    state.demo = !state.demo;
    applyPolicyToControls();
    renderAll();
  });
  els.policyBtn.addEventListener("click", () => {
    policyModal.open({
      authRequired: state.authRequired,
      authenticated: state.authenticated,
      policy: state.policy,
    });
  });
  els.bannerDemoBtn.addEventListener("click", enableDemo);
  els.compareDemoBtn.addEventListener("click", enableDemo);

  els.refreshBtn.addEventListener("click", () => void refreshActiveData());
  els.compareRefreshBtn.addEventListener("click", () => void refreshActiveData());

  els.editDeviceBtn.addEventListener("click", () => {
    const dev = state.devices.find((d) => d.id === state.deviceId);
    if (!dev) return;
    els.editDeviceName.value = dev.name;
    els.editDeviceLayout.value = isLayoutId(dev.layout) ? dev.layout : DEFAULT_LAYOUT_ID;
    dropdowns.editLayout.sync();
    els.editDevicePanel.classList.remove("hidden");
  });
  els.cancelDeviceBtn.addEventListener("click", () => {
    els.editDevicePanel.classList.add("hidden");
  });
  els.saveDeviceBtn.addEventListener("click", () => void saveDeviceEdit());

  let resizeTimer: number | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => renderAll(), 120);
  });
}

async function init(): Promise<void> {
  populateLayoutSelects();
  bindEvents();
  await refreshActiveData();
}

void init();
