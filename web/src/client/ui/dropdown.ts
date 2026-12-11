export interface DropdownOptionDecoration {
  swatch?: string;
}

export type OptionDecorator = (value: string) => DropdownOptionDecoration | undefined;

export class CustomDropdown {
  private select: HTMLSelectElement;
  private wrapper: HTMLDivElement;
  private trigger: HTMLButtonElement;
  private labelEl: HTMLSpanElement;
  private swatchEl: HTMLSpanElement;
  private menu: HTMLDivElement;
  private open = false;
  private decorate?: OptionDecorator;

  constructor(select: HTMLSelectElement, decorate?: OptionDecorator) {
    this.select = select;
    this.decorate = decorate;

    this.wrapper = document.createElement("div");
    this.wrapper.className = "cselect";

    this.trigger = document.createElement("button");
    this.trigger.type = "button";
    this.trigger.className = "cselect-trigger";
    this.trigger.setAttribute("aria-haspopup", "listbox");
    this.trigger.setAttribute("aria-expanded", "false");

    this.swatchEl = document.createElement("span");
    this.swatchEl.className = "cselect-swatch hidden";

    this.labelEl = document.createElement("span");
    this.labelEl.className = "cselect-label";

    const chevron = document.createElement("span");
    chevron.className = "cselect-chevron";
    chevron.innerHTML = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    this.trigger.append(this.swatchEl, this.labelEl, chevron);

    this.menu = document.createElement("div");
    this.menu.className = "cselect-menu";
    this.menu.setAttribute("role", "listbox");

    select.classList.add("cselect-native");
    select.tabIndex = -1;
    select.parentNode?.insertBefore(this.wrapper, select);
    this.wrapper.append(select, this.trigger, this.menu);

    this.trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle();
    });

    document.addEventListener("click", (e) => {
      if (this.open && !this.wrapper.contains(e.target as Node)) {
        this.close();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (this.open && e.key === "Escape") {
        this.close();
        this.trigger.focus();
      }
    });

    this.sync();
  }

  public sync(): void {
    const options = Array.from(this.select.options);
    const selected = options[this.select.selectedIndex] || options[0];
    this.labelEl.textContent = selected ? selected.textContent || "" : "";

    const activeDeco = selected && this.decorate ? this.decorate(selected.value) : undefined;
    if (activeDeco?.swatch) {
      this.swatchEl.style.background = activeDeco.swatch;
      this.swatchEl.classList.remove("hidden");
    } else {
      this.swatchEl.classList.add("hidden");
    }

    this.menu.innerHTML = "";
    for (const opt of options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cselect-item";
      btn.setAttribute("role", "option");
      const isSelected = opt.value === this.select.value;
      if (isSelected) {
        btn.classList.add("selected");
        btn.setAttribute("aria-selected", "true");
      }

      const left = document.createElement("span");
      left.className = "cselect-item-left";

      const deco = this.decorate ? this.decorate(opt.value) : undefined;
      if (deco?.swatch) {
        const dot = document.createElement("span");
        dot.className = "cselect-swatch";
        dot.style.background = deco.swatch;
        left.appendChild(dot);
      }

      const text = document.createElement("span");
      text.textContent = opt.textContent || "";
      left.appendChild(text);

      const check = document.createElement("span");
      check.className = "cselect-check";
      check.innerHTML = isSelected
        ? `<svg width="13" height="13" viewBox="0 0 14 14" fill="none"><path d="M3 7.2L5.7 10L11 4.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`
        : "";

      btn.append(left, check);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.select.value !== opt.value) {
          this.select.value = opt.value;
          this.select.dispatchEvent(new Event("change", { bubbles: true }));
        }
        this.sync();
        this.close();
      });

      this.menu.appendChild(btn);
    }
  }

  private toggle(): void {
    if (this.open) this.close();
    else this.openMenu();
  }

  private openMenu(): void {
    // Close any other open dropdowns
    document.dispatchEvent(new CustomEvent("cselect:close-others", { detail: this }));
    this.sync();
    this.open = true;
    this.wrapper.classList.add("open");
    this.trigger.setAttribute("aria-expanded", "true");

    // Flip horizontal alignment if menu would overflow right edge
    this.menu.classList.remove("align-right");
    const rect = this.menu.getBoundingClientRect();
    if (rect.right > window.innerWidth - 12) {
      this.menu.classList.add("align-right");
    }
  }

  private close(): void {
    if (!this.open) return;
    this.open = false;
    this.wrapper.classList.remove("open");
    this.trigger.setAttribute("aria-expanded", "false");
  }

  public bindGlobalClose(): void {
    document.addEventListener("cselect:close-others", (e) => {
      if ((e as CustomEvent).detail !== this) {
        this.close();
      }
    });
  }
}
