import type {
  AccessPolicy,
  LayoutId,
  PolicyEndpoint,
  PublicMode,
  RangePreset,
} from "../../shared/types";
import { LAYOUT_LIST } from "../layouts/index";

export interface PolicyModalCallbacks {
  getToken: () => string;
  setToken: (token: string) => void;
  onSavePolicy: (policy: AccessPolicy) => Promise<void>;
  onAuthChange: () => Promise<void>;
}

const ENDPOINTS: Array<{ id: PolicyEndpoint; label: string }> = [
  { id: "stats", label: "统计 (/api/stats)" },
  { id: "devices", label: "设备列表 (/api/devices)" },
  { id: "days", label: "日期列表 (/api/days)" },
  { id: "compare", label: "双设备对比 (/api/compare)" },
  { id: "embed", label: "博客 SVG (/embed/*.svg)" },
];

const RANGES: Array<{ id: RangePreset; label: string }> = [
  { id: "today", label: "今天" },
  { id: "7d", label: "近 7 天" },
  { id: "30d", label: "近 30 天" },
  { id: "all", label: "全部（永久）" },
];

function parseCsv(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export class PolicyModal {
  private overlay: HTMLDivElement;
  private cb: PolicyModalCallbacks;
  private authRequired = false;
  private authenticated = false;
  private policy: AccessPolicy | null = null;

  constructor(cb: PolicyModalCallbacks) {
    this.cb = cb;
    this.overlay = document.createElement("div");
    this.overlay.className = "modal-overlay hidden";
    this.overlay.addEventListener("click", (e) => {
      if (e.target === this.overlay) this.close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.overlay.classList.contains("hidden")) {
        this.close();
      }
    });
    document.body.appendChild(this.overlay);
  }

  public open(opts: {
    authRequired: boolean;
    authenticated: boolean;
    policy: AccessPolicy;
  }): void {
    this.authRequired = opts.authRequired;
    this.authenticated = opts.authenticated;
    this.policy = structuredClone(opts.policy);
    this.render();
    this.overlay.classList.remove("hidden");
  }

  public close(): void {
    this.overlay.classList.add("hidden");
  }

  private render(): void {
    if (!this.policy) return;
    const p = this.policy;
    const canEdit = !this.authRequired || this.authenticated;

    const epChecks = ENDPOINTS.map(
      (ep) => `
      <label class="pm-check">
        <input type="checkbox" data-ep="${ep.id}" ${p.allowed_endpoints.includes(ep.id) ? "checked" : ""} />
        <span>${ep.label}</span>
      </label>`
    ).join("");

    const rangeChecks = RANGES.map(
      (r) => `
      <label class="pm-check">
        <input type="checkbox" data-range="${r.id}" ${p.allowed_ranges.includes(r.id) ? "checked" : ""} />
        <span>${r.label}</span>
      </label>`
    ).join("");

    const layoutChecks = LAYOUT_LIST.map(
      (l) => `
      <label class="pm-check">
        <input type="checkbox" data-layout="${l.id}" ${p.allowed_layouts.includes(l.id) ? "checked" : ""} />
        <span>${l.name}</span>
      </label>`
    ).join("");

    this.overlay.innerHTML = `
      <div class="modal-card" role="dialog" aria-label="访问权限与策略">
        <div class="modal-head">
          <h2>访问权限与公开策略</h2>
          <button type="button" class="cal-nav-btn" data-close="1" aria-label="关闭">✕</button>
        </div>

        <div class="pm-section">
          <div class="pm-label">管理员 Token ${this.authenticated ? '<span class="pm-tag-ok">已解锁</span>' : this.authRequired ? '<span class="pm-tag-warn">未解锁</span>' : '<span class="pm-tag-muted">本地无密码模式</span>'}</div>
          <div class="pm-token-row">
            <input type="password" class="input pm-token-input" id="pm-token" placeholder="输入 HUB_TOKEN 解锁全部功能与策略修改" value="${this.cb.getToken()}" />
            <button type="button" class="btn-primary" id="pm-unlock-btn">应用 Token</button>
            ${this.cb.getToken() ? '<button type="button" class="btn-ghost" id="pm-logout-btn">清除</button>' : ""}
          </div>
        </div>

        <div class="pm-editor ${canEdit ? "" : "pm-disabled"}">
          <div class="pm-presets">
            <span class="pm-label">快捷模板：</span>
            <button type="button" class="cal-action-ghost" data-preset="blog">博客公开（仅永久 + 104/98）</button>
            <button type="button" class="cal-action-ghost" data-preset="open">全站公开只读</button>
            <button type="button" class="cal-action-ghost" data-preset="private">完全私有（全需 Token）</button>
          </div>

          <div class="pm-section">
            <div class="pm-label">公开模式</div>
            <div class="pm-row">
              <label class="pm-check"><input type="radio" name="pm-mode" value="open" ${p.public_mode === "open" ? "checked" : ""} /><span>完全开放只读 (open)</span></label>
              <label class="pm-check"><input type="radio" name="pm-mode" value="restricted" ${p.public_mode === "restricted" ? "checked" : ""} /><span>按规则限制 (restricted)</span></label>
              <label class="pm-check"><input type="radio" name="pm-mode" value="private" ${p.public_mode === "private" ? "checked" : ""} /><span>完全私有 (private)</span></label>
            </div>
          </div>

          <div class="pm-section">
            <div class="pm-label">公开可访问接口白名单</div>
            <div class="pm-row">${epChecks}</div>
          </div>

          <div class="pm-section">
            <div class="pm-label">公开允许的时间范围</div>
            <div class="pm-row">${rangeChecks}</div>
            <div class="pm-row" style="margin-top:6px">
              <label class="pm-check"><input type="checkbox" id="pm-single-day" ${p.allow_single_day ? "checked" : ""} /><span>允许查看指定单日 (?day=)</span></label>
              <label class="pm-check"><input type="checkbox" id="pm-custom-range" ${p.allow_custom_range ? "checked" : ""} /><span>允许自定义区间 (?from&amp;to)</span></label>
              <label class="pm-check"><input type="checkbox" id="pm-daily-trend" ${p.include_daily_trend ? "checked" : ""} /><span>公开返回按天趋势明细</span></label>
            </div>
          </div>

          <div class="pm-section">
            <div class="pm-label">公开可见键盘配列（全不勾选 = 全部允许）</div>
            <div class="pm-row">${layoutChecks}</div>
          </div>

          <div class="pm-grid-2">
            <div class="pm-section">
              <div class="pm-label">设备白名单（device_id，逗号分隔）</div>
              <input type="text" class="input pm-full" id="pm-dev-allow" value="${p.device_allowlist.join(", ")}" placeholder="留空表示不限" />
            </div>
            <div class="pm-section">
              <div class="pm-label">设备黑名单（隐藏私密设备）</div>
              <input type="text" class="input pm-full" id="pm-dev-deny" value="${p.device_denylist.join(", ")}" placeholder="例如公司电脑 device_id" />
            </div>
            <div class="pm-section">
              <div class="pm-label">IP 白名单（逗号分隔）</div>
              <input type="text" class="input pm-full" id="pm-ip-allow" value="${p.ip_allowlist.join(", ")}" placeholder="留空表示不限" />
            </div>
            <div class="pm-section">
              <div class="pm-label">IP 黑名单（逗号分隔）</div>
              <input type="text" class="input pm-full" id="pm-ip-deny" value="${p.ip_denylist.join(", ")}" placeholder="例如 1.2.3.4" />
            </div>
          </div>

          <div class="modal-foot">
            <span id="pm-msg" class="muted"></span>
            <div class="edit-actions">
              <button type="button" class="btn-ghost" data-close="1">取消</button>
              <button type="button" class="btn-primary" id="pm-save-btn" ${canEdit ? "" : "disabled"}>保存策略</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.overlay.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => this.close());
    });

    this.overlay.querySelector("#pm-unlock-btn")?.addEventListener("click", async () => {
      const input = this.overlay.querySelector<HTMLInputElement>("#pm-token");
      this.cb.setToken(input?.value.trim() || "");
      await this.cb.onAuthChange();
      this.close();
    });

    this.overlay.querySelector("#pm-logout-btn")?.addEventListener("click", async () => {
      this.cb.setToken("");
      await this.cb.onAuthChange();
      this.close();
    });

    this.overlay.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.dataset.preset;
        if (kind === "blog") {
          this.policy = {
            public_mode: "restricted",
            allowed_endpoints: ["stats", "embed"],
            allowed_ranges: ["all"],
            allow_single_day: false,
            allow_custom_range: false,
            include_daily_trend: false,
            allowed_layouts: ["full", "98"],
            device_allowlist: [],
            device_denylist: [],
            ip_allowlist: [],
            ip_denylist: [],
          };
        } else if (kind === "private") {
          this.policy = {
            public_mode: "private",
            allowed_endpoints: [],
            allowed_ranges: [],
            allow_single_day: false,
            allow_custom_range: false,
            include_daily_trend: false,
            allowed_layouts: [],
            device_allowlist: [],
            device_denylist: [],
            ip_allowlist: [],
            ip_denylist: [],
          };
        } else {
          this.policy = {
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
        this.render();
      });
    });

    this.overlay.querySelector("#pm-save-btn")?.addEventListener("click", async () => {
      const next = this.collectPolicyFromForm();
      const msgEl = this.overlay.querySelector<HTMLSpanElement>("#pm-msg");
      try {
        await this.cb.onSavePolicy(next);
        this.close();
      } catch (err) {
        if (msgEl) msgEl.textContent = err instanceof Error ? err.message : "保存失败";
      }
    });
  }

  private collectPolicyFromForm(): AccessPolicy {
    const modeEl = this.overlay.querySelector<HTMLInputElement>('input[name="pm-mode"]:checked');
    const mode = (modeEl?.value || "open") as PublicMode;

    const allowed_endpoints: PolicyEndpoint[] = [];
    this.overlay.querySelectorAll<HTMLInputElement>("input[data-ep]:checked").forEach((el) => {
      allowed_endpoints.push(el.dataset.ep as PolicyEndpoint);
    });

    const allowed_ranges: RangePreset[] = [];
    this.overlay.querySelectorAll<HTMLInputElement>("input[data-range]:checked").forEach((el) => {
      allowed_ranges.push(el.dataset.range as RangePreset);
    });

    const allowed_layouts: LayoutId[] = [];
    this.overlay.querySelectorAll<HTMLInputElement>("input[data-layout]:checked").forEach((el) => {
      allowed_layouts.push(el.dataset.layout as LayoutId);
    });

    const checked = (id: string) =>
      Boolean(this.overlay.querySelector<HTMLInputElement>(`#${id}`)?.checked);
    const val = (id: string) =>
      this.overlay.querySelector<HTMLInputElement>(`#${id}`)?.value || "";

    return {
      public_mode: mode,
      allowed_endpoints,
      allowed_ranges,
      allow_single_day: checked("pm-single-day"),
      allow_custom_range: checked("pm-custom-range"),
      include_daily_trend: checked("pm-daily-trend"),
      allowed_layouts,
      device_allowlist: parseCsv(val("pm-dev-allow")),
      device_denylist: parseCsv(val("pm-dev-deny")),
      ip_allowlist: parseCsv(val("pm-ip-allow")),
      ip_denylist: parseCsv(val("pm-ip-deny")),
    };
  }
}
