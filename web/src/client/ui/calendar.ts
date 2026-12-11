export interface DateSelection {
  from: string;
  to: string;
}

export interface CalendarCallbacks {
  onSelect: (selection: DateSelection | null) => void;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function parseYmd(s: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function shiftDay(ymd: string, delta: number): string {
  const p = parseYmd(ymd);
  if (!p) return ymd;
  const dt = new Date(p.y, p.m - 1, p.d + delta);
  return formatYmd(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
}

function localTodayStr(): string {
  const now = new Date();
  return formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export class DateRangeCalendar {
  private host: HTMLElement;
  private cb: CalendarCallbacks;
  private wrapper: HTMLDivElement;
  private trigger: HTMLButtonElement;
  private labelEl: HTMLSpanElement;
  private popover: HTMLDivElement;
  private monthLabel: HTMLSpanElement;
  private gridEl: HTMLDivElement;
  private footerInfo: HTMLSpanElement;
  private applySingleBtn: HTMLButtonElement;
  private clearBtn: HTMLButtonElement;

  private open = false;
  private today = localTodayStr();
  private viewYear: number;
  private viewMonth: number; // 1..12
  private availableDays = new Set<string>();
  private selection: DateSelection | null = null;
  private pendingStart: string | null = null;
  private hoverDay: string | null = null;

  constructor(host: HTMLElement, cb: CalendarCallbacks) {
    this.host = host;
    this.cb = cb;

    const now = new Date();
    this.viewYear = now.getFullYear();
    this.viewMonth = now.getMonth() + 1;

    this.wrapper = document.createElement("div");
    this.wrapper.className = "cal-wrap";

    this.trigger = document.createElement("button");
    this.trigger.type = "button";
    this.trigger.className = "cselect-trigger cal-trigger";
    this.trigger.setAttribute("aria-haspopup", "dialog");
    this.trigger.setAttribute("aria-expanded", "false");

    const icon = document.createElement("span");
    icon.className = "cal-icon";
    icon.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="2" y="3.2" width="12" height="10.8" rx="2.2" stroke="currentColor" stroke-width="1.4"/><path d="M2 6.5H14M5.2 1.8V4M10.8 1.8V4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;

    this.labelEl = document.createElement("span");
    this.labelEl.textContent = "日期 / 区间";

    const chevron = document.createElement("span");
    chevron.className = "cselect-chevron";
    chevron.innerHTML = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    this.trigger.append(icon, this.labelEl, chevron);

    this.popover = document.createElement("div");
    this.popover.className = "cal-popover";
    this.popover.setAttribute("role", "dialog");
    this.popover.setAttribute("aria-label", "选择日期或区间");

    // Quick preset bar
    const quickBar = document.createElement("div");
    quickBar.className = "cal-presets";
    const presets: Array<{ label: string; get: () => DateSelection }> = [
      { label: "今天", get: () => ({ from: this.today, to: this.today }) },
      {
        label: "昨天",
        get: () => {
          const y = shiftDay(this.today, -1);
          return { from: y, to: y };
        },
      },
      { label: "近 7 天", get: () => ({ from: shiftDay(this.today, -6), to: this.today }) },
      { label: "近 14 天", get: () => ({ from: shiftDay(this.today, -13), to: this.today }) },
      { label: "近 30 天", get: () => ({ from: shiftDay(this.today, -29), to: this.today }) },
      {
        label: "本月",
        get: () => {
          const p = parseYmd(this.today);
          const start = p ? formatYmd(p.y, p.m, 1) : this.today;
          return { from: start, to: this.today };
        },
      },
      {
        label: "上月",
        get: () => {
          const p = parseYmd(this.today);
          if (!p) return { from: this.today, to: this.today };
          const firstPrev = new Date(p.y, p.m - 2, 1);
          const lastPrev = new Date(p.y, p.m - 1, 0);
          return {
            from: formatYmd(firstPrev.getFullYear(), firstPrev.getMonth() + 1, 1),
            to: formatYmd(lastPrev.getFullYear(), lastPrev.getMonth() + 1, lastPrev.getDate()),
          };
        },
      },
    ];

    for (const preset of presets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cal-preset-btn";
      btn.textContent = preset.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sel = preset.get();
        this.applySelection(sel, true);
      });
      quickBar.appendChild(btn);
    }

    // Calendar body
    const body = document.createElement("div");
    body.className = "cal-body";

    const nav = document.createElement("div");
    nav.className = "cal-nav";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "cal-nav-btn";
    prevBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M8.5 3.5L5 7L8.5 10.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.stepMonth(-1);
    });

    this.monthLabel = document.createElement("span");
    this.monthLabel.className = "cal-month-title";

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "cal-nav-btn";
    nextBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M5.5 3.5L9 7L5.5 10.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.stepMonth(1);
    });

    nav.append(prevBtn, this.monthLabel, nextBtn);

    const weekdays = document.createElement("div");
    weekdays.className = "cal-weekdays";
    for (const w of ["一", "二", "三", "四", "五", "六", "日"]) {
      const el = document.createElement("span");
      el.textContent = w;
      weekdays.appendChild(el);
    }

    this.gridEl = document.createElement("div");
    this.gridEl.className = "cal-grid";
    this.gridEl.addEventListener("mouseleave", () => {
      if (this.hoverDay !== null) {
        this.hoverDay = null;
        this.renderGrid();
      }
    });

    const footer = document.createElement("div");
    footer.className = "cal-footer";

    this.footerInfo = document.createElement("span");
    this.footerInfo.className = "cal-footer-info";

    const footerActions = document.createElement("div");
    footerActions.className = "cal-footer-actions";

    this.applySingleBtn = document.createElement("button");
    this.applySingleBtn.type = "button";
    this.applySingleBtn.className = "cal-action-primary hidden";
    this.applySingleBtn.textContent = "仅看当天";
    this.applySingleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.pendingStart) {
        this.applySelection({ from: this.pendingStart, to: this.pendingStart }, true);
      }
    });

    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "cal-action-ghost";
    this.clearBtn.textContent = "重置";
    this.clearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.pendingStart = null;
      this.hoverDay = null;
      this.selection = null;
      this.updateTriggerLabel();
      this.renderGrid();
      this.close();
      this.cb.onSelect(null);
    });

    footerActions.append(this.applySingleBtn, this.clearBtn);
    footer.append(this.footerInfo, footerActions);

    body.append(nav, weekdays, this.gridEl, footer);
    this.popover.append(quickBar, body);

    this.wrapper.append(this.trigger, this.popover);
    this.host.appendChild(this.wrapper);

    this.trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle();
    });

    document.addEventListener("click", (e) => {
      if (this.open && !this.wrapper.contains(e.target as Node)) {
        this.commitPendingAndClose();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (this.open && e.key === "Escape") {
        this.pendingStart = null;
        this.hoverDay = null;
        this.close();
        this.trigger.focus();
      }
    });

    document.addEventListener("cselect:close-others", (e) => {
      if ((e as CustomEvent).detail !== this) {
        this.close();
      }
    });

    this.renderGrid();
  }

  public setAvailableDays(days: readonly string[], today: string): void {
    this.availableDays = new Set(days);
    if (today && parseYmd(today)) {
      this.today = today;
    }
    this.renderGrid();
  }

  public clearExternal(): void {
    this.selection = null;
    this.pendingStart = null;
    this.hoverDay = null;
    this.updateTriggerLabel();
    this.renderGrid();
  }

  private stepMonth(delta: number): void {
    const dt = new Date(this.viewYear, this.viewMonth - 1 + delta, 1);
    this.viewYear = dt.getFullYear();
    this.viewMonth = dt.getMonth() + 1;
    this.renderGrid();
  }

  private applySelection(sel: DateSelection, closeAfter: boolean): void {
    this.selection = sel;
    this.pendingStart = null;
    this.hoverDay = null;
    const p = parseYmd(sel.to);
    if (p) {
      this.viewYear = p.y;
      this.viewMonth = p.m;
    }
    this.updateTriggerLabel();
    this.renderGrid();
    if (closeAfter) this.close();
    this.cb.onSelect(sel);
  }

  private commitPendingAndClose(): void {
    if (this.pendingStart) {
      const d = this.pendingStart;
      this.applySelection({ from: d, to: d }, true);
    } else {
      this.close();
    }
  }

  private updateTriggerLabel(): void {
    if (!this.selection) {
      this.labelEl.textContent = "日期 / 区间";
      this.trigger.classList.remove("cal-active");
      return;
    }
    this.trigger.classList.add("cal-active");
    if (this.selection.from === this.selection.to) {
      this.labelEl.textContent = this.selection.from;
    } else {
      const sameYear = this.selection.from.slice(0, 4) === this.selection.to.slice(0, 4);
      this.labelEl.textContent = sameYear
        ? `${this.selection.from.slice(5)} ~ ${this.selection.to.slice(5)}`
        : `${this.selection.from} ~ ${this.selection.to}`;
    }
  }

  private getVisualRange(): { from: string; to: string } | null {
    if (this.pendingStart) {
      const end = this.hoverDay || this.pendingStart;
      return this.pendingStart <= end
        ? { from: this.pendingStart, to: end }
        : { from: end, to: this.pendingStart };
    }
    return this.selection;
  }

  private renderGrid(): void {
    this.monthLabel.textContent = `${this.viewYear} 年 ${this.viewMonth} 月`;
    const firstDay = new Date(this.viewYear, this.viewMonth - 1, 1);
    const daysInMonth = new Date(this.viewYear, this.viewMonth, 0).getDate();
    // Monday-first offset: 0 (Mon) .. 6 (Sun)
    const startOffset = (firstDay.getDay() + 6) % 7;

    const activeRange = this.getVisualRange();
    this.gridEl.innerHTML = "";

    for (let i = 0; i < startOffset; i++) {
      const pad = document.createElement("span");
      pad.className = "cal-cell-empty";
      this.gridEl.appendChild(pad);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = formatYmd(this.viewYear, this.viewMonth, d);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cal-day";
      btn.textContent = String(d);

      if (ymd === this.today) btn.classList.add("is-today");
      if (this.availableDays.has(ymd)) {
        btn.classList.add("has-data");
        const dot = document.createElement("span");
        dot.className = "cal-dot";
        btn.appendChild(dot);
      }

      if (activeRange) {
        if (ymd === activeRange.from && ymd === activeRange.to) {
          btn.classList.add("is-selected", "is-single");
        } else if (ymd === activeRange.from) {
          btn.classList.add("is-selected", "is-range-start");
        } else if (ymd === activeRange.to) {
          btn.classList.add("is-selected", "is-range-end");
        } else if (ymd > activeRange.from && ymd < activeRange.to) {
          btn.classList.add("is-in-range");
        }
      }

      btn.addEventListener("mouseenter", () => {
        if (this.pendingStart && this.hoverDay !== ymd) {
          this.hoverDay = ymd;
          this.renderGrid();
        }
      });

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!this.pendingStart) {
          this.pendingStart = ymd;
          this.hoverDay = ymd;
          this.renderGrid();
        } else {
          const [from, to] =
            this.pendingStart <= ymd ? [this.pendingStart, ymd] : [ymd, this.pendingStart];
          this.applySelection({ from, to }, true);
        }
      });

      this.gridEl.appendChild(btn);
    }

    if (this.pendingStart) {
      this.footerInfo.textContent = `起 ${this.pendingStart.slice(5)} · 选结束日`;
      this.applySingleBtn.classList.remove("hidden");
    } else if (this.selection) {
      this.footerInfo.textContent =
        this.selection.from === this.selection.to
          ? `已选：${this.selection.from}`
          : `${this.selection.from} ~ ${this.selection.to}`;
      this.applySingleBtn.classList.add("hidden");
    } else {
      this.footerInfo.textContent = "点击日期选单日，点两次选区间";
      this.applySingleBtn.classList.add("hidden");
    }
  }

  private toggle(): void {
    if (this.open) this.commitPendingAndClose();
    else this.openPopover();
  }

  private openPopover(): void {
    document.dispatchEvent(new CustomEvent("cselect:close-others", { detail: this }));
    this.open = true;
    this.wrapper.classList.add("open");
    this.trigger.setAttribute("aria-expanded", "true");
    this.renderGrid();

    this.popover.classList.remove("align-right");
    const rect = this.popover.getBoundingClientRect();
    if (rect.right > window.innerWidth - 12) {
      this.popover.classList.add("align-right");
    }
  }

  private close(): void {
    if (!this.open) return;
    this.open = false;
    this.wrapper.classList.remove("open");
    this.trigger.setAttribute("aria-expanded", "false");
  }
}
