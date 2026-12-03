// The side navigation, shared by both layouts: grouped screens with names,
// the Library (keys, snippets, vault), and Commands, layout and Settings at
// the bottom. It can fold down to icons only. What it lists comes from
// nav-model.ts; main.ts says what each entry does.

import { el } from "./dom";
import { icon, type IconName } from "./icons";
import { nextFocus, type NavGroup, type NavItem, type NavView } from "./nav-model";

export interface NavActions {
  /** Shows a screen, or opens what an action entry stands for. */
  open: (item: NavItem) => void;
  /** Runs a palette command (Commands, layout, Settings). */
  run: (id: string) => void;
  /** The shortcut for a palette command, for tooltips. */
  shortcut: (id: string) => string | undefined;
  /** The navigation was folded or unfolded by the person. */
  collapsedChanged: (collapsed: boolean) => void;
}

export class SideNav {
  private readonly body: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly items = new Map<string, HTMLButtonElement>();
  private readonly badges = new Map<string, string>();
  private current: NavView = "terminals";
  private groups: NavGroup[] = [];
  private otherLayout: { id: string; label: string } = { id: "layout.studio", label: "Studio layout" };

  constructor(
    readonly root: HTMLElement,
    private readonly actions: NavActions,
  ) {
    root.classList.add("nav");
    root.setAttribute("aria-label", "Main");
    const brand = el("div", { className: "nav-brand", title: "Setu" }, el("span", { className: "nav-logo" }, icon("logo", 20)), el("span", { className: "nav-name" }, "Setu"));
    this.body = el("div", { className: "nav-body" });
    this.foot = el("div", { className: "nav-foot" });
    root.replaceChildren(brand, this.body, this.foot);
    root.addEventListener("keydown", (e) => this.onKey(e));
  }

  get collapsed() {
    return this.root.dataset.collapsed === "true";
  }

  setCollapsed(collapsed: boolean) {
    this.root.dataset.collapsed = String(collapsed);
    this.renderFoot();
  }

  /** Draws the entries again (after a Features change). */
  setGroups(groups: NavGroup[]) {
    this.groups = groups;
    this.render();
  }

  /** Which layout the layout entry switches to. */
  setOtherLayout(id: string, label: string) {
    this.otherLayout = { id, label };
    this.renderFoot();
  }

  /** Marks the screen that is showing. */
  setCurrent(view: NavView) {
    this.current = view;
    for (const [id, b] of this.items) {
      if (id === view) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    }
    this.roving();
  }

  /** A count on an entry (Problems), or nothing for "". */
  badge(id: NavView, text: string) {
    this.badges.set(id, text);
    const b = this.items.get(id);
    if (b) this.drawBadge(b, id);
  }

  private render() {
    this.items.clear();
    this.body.replaceChildren(
      ...this.groups.map((g) => {
        const group = el("div", { className: "nav-group" });
        group.setAttribute("role", "group");
        if (g.title) {
          const id = `nav-heading-${g.title.toLowerCase()}`;
          group.setAttribute("aria-labelledby", id);
          group.append(el("div", { className: "nav-heading", id }, el("span", {}, g.title)));
        } else {
          group.setAttribute("aria-label", "Sessions");
        }
        for (const item of g.items) {
          const b = this.button(item.icon, item.label, item.command, () => this.actions.open(item));
          b.dataset.id = item.id;
          if (item.kind === "action") b.setAttribute("aria-haspopup", "dialog");
          this.items.set(item.id, b);
          this.drawBadge(b, item.id);
          group.append(b);
        }
        return group;
      }),
    );
    this.renderFoot();
    this.setCurrent(this.current);
  }

  private renderFoot() {
    const collapsed = this.collapsed;
    const fold = this.button(collapsed ? "chevronRight" : "chevronLeft", collapsed ? "Show names" : "Hide names", "nav.toggle", () => {
      this.setCollapsed(!this.collapsed);
      this.actions.collapsedChanged(this.collapsed);
      this.foot.querySelector<HTMLElement>(".nav-fold")?.focus();
    });
    fold.classList.add("nav-fold");
    fold.setAttribute("aria-expanded", String(!collapsed));
    this.foot.replaceChildren(
      this.button("command", "Commands", "palette.open", () => this.actions.run("palette.open")),
      this.button("layout", this.otherLayout.label, this.otherLayout.id, () => this.actions.run(this.otherLayout.id)),
      this.button("settings", "Settings", "settings.open", () => this.actions.run("settings.open")),
      fold,
    );
    this.roving();
  }

  private button(name: IconName, label: string, command: string, run: () => void) {
    const keys = this.actions.shortcut(command);
    const b = el("button", { type: "button", className: "nav-item" }, icon(name, 18), el("span", { className: "nav-label" }, label));
    b.title = keys ? `${label} (${keys})` : label;
    b.setAttribute("aria-label", label);
    if (keys) b.setAttribute("aria-keyshortcuts", keys.replace(/\s+/g, ""));
    b.onclick = run;
    return b;
  }

  private drawBadge(b: HTMLButtonElement, id: string) {
    const text = this.badges.get(id) ?? "";
    let badge = b.querySelector<HTMLElement>(".nav-badge");
    if (!badge) {
      badge = el("span", { className: "nav-badge" });
      b.append(badge);
    }
    badge.textContent = text;
    badge.hidden = !text;
    const label = b.querySelector(".nav-label")?.textContent ?? "";
    b.setAttribute("aria-label", text ? `${label}, ${text}` : label);
  }

  /** One entry in the tab order (the current screen); arrows move between the rest. */
  private roving() {
    const all = this.all();
    const current = this.items.get(this.current) ?? all[0];
    for (const b of all) b.tabIndex = b === current ? 0 : -1;
  }

  private all() {
    return [...this.root.querySelectorAll<HTMLButtonElement>(".nav-item")];
  }

  private onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const all = this.all();
    const index = all.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const next = nextFocus(index, all.length, e.key);
    if (next === null) return;
    e.preventDefault();
    for (const b of all) b.tabIndex = -1;
    all[next].tabIndex = 0;
    all[next].focus();
  }
}
