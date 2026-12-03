// The Containers tab of the Server view: Docker or Podman containers on a
// saved host, one container's status and logs, and starting, stopping or
// restarting it. Like Services, a change shows the exact command (asked from
// Rust, which builds the same command again when it runs) and waits for a
// yes. src-tauri/src/server.rs does the work.

import { confirmDialog, el, errorText } from "./dom";
import { icon } from "./icons";
import {
  serverContainerAction,
  serverContainerCommand,
  serverContainerDetails,
  serverContainerLogs,
  serverContainers,
  serverContainerStats,
  serverContainerShellCommand,
  type ActionResult,
  type Container,
  type ContainerAction,
  type ContainerDetails,
  type ContainerRuntime,
  type ContainerShell,
  type ContainerStat,
} from "./ipc";
import { enabled } from "./features";
import { shellConfirm, containerActions, containerConfirm, containerCounts, containerFacts, containerState, filterContainers, groupContainers, memoryText, shortId, statFor, statText, type ContainerFilter } from "./containers-model";

/** How often CPU and memory are read while the tab is on screen. */
const STATS_EVERY_MS = 5000;
import { confirmBody, resultBox, type PaneContext } from "./server-panes";
import { DEFAULT_LOG_LINES, LOG_LINES } from "./server-model";

export class ContainersPane {
  readonly root: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly filters = new Map<ContainerFilter, HTMLButtonElement>();
  private readonly list: HTMLElement;
  private readonly listNote: HTMLElement;
  private readonly detail: HTMLElement;
  private containers: Container[] = [];
  private runtime: ContainerRuntime | null = null;
  private filter: ContainerFilter = "all";
  private selected: string | null = null;
  private lines = DEFAULT_LOG_LINES;
  private loadedFor = "";
  private gen = 0;
  private stats: ContainerStat[] = [];
  private statsTimer: number | null = null;
  private statsBusy = false;
  /** Compose projects folded away, for this host. */
  private readonly folded = new Set<string>();

  private shell: ContainerShell = "sh";

  constructor(
    private readonly ctx: PaneContext,
    private readonly openShell?: (host: string, runtime: ContainerRuntime, container: string, shell: ContainerShell, sudo: boolean) => Promise<void>,
  ) {
    this.search = el("input", { type: "search", className: "srv-search", placeholder: "Filter by name, image or id", spellcheck: false, autocomplete: "off" });
    this.search.oninput = () => this.renderList();
    const chips = el("div", { className: "srv-filters", role: "group" });
    chips.setAttribute("aria-label", "Show");
    for (const f of ["all", "running", "stopped", "problem"] as const) {
      const b = el("button", { type: "button", className: "srv-chip" });
      b.onclick = () => {
        this.filter = f;
        this.renderList();
      };
      this.filters.set(f, b);
      chips.append(b);
    }
    this.list = el("div", { className: "srv-list", role: "listbox" });
    this.list.setAttribute("aria-label", "Containers");
    this.list.onkeydown = (e) => this.onListKey(e);
    this.listNote = el("p", { className: "muted srv-list-note", hidden: true });
    this.detail = el("section", { className: "host-card srv-detail" });
    this.root = el("div", { className: "srv-body" }, el("div", { className: "host-card srv-side" }, this.search, chips, this.list, this.listNote), this.detail);
    this.renderDetail(null);
  }

  /** Reads the list unless it is already there for this host. */
  async load(force = false) {
    const host = this.ctx.host();
    if (!host || (!force && this.loadedFor === host)) return;
    if (this.loadedFor !== host) {
      this.selected = null;
      this.folded.clear();
      this.stats = [];
    }
    this.loadedFor = host;
    const gen = ++this.gen;
    this.containers = [];
    this.list.replaceChildren(el("p", { className: "muted srv-loading" }, `Reading containers on ${host}…`));
    this.renderDetail(null);
    try {
      const r = await serverContainers(host, this.ctx.sudo());
      if (gen !== this.gen) return;
      this.runtime = r.runtime;
      this.containers = r.containers;
      this.listNote.hidden = !r.truncated && !!r.runtime;
      this.listNote.textContent = !r.runtime ? "" : r.truncated ? "This server has more containers than Setu lists; filter to find one." : "";
      if (!r.runtime) {
        this.renderList();
        this.detail.replaceChildren(
          el("div", { className: "srv-placeholder muted" }, icon("server", 28), el("p", {}, `${host} has neither Docker nor Podman. Setu reads containers with the docker or podman command already on the server; it installs nothing.`)),
        );
        return;
      }
      if (this.selected && !this.containers.some((c) => c.name === this.selected)) this.selected = null;
      this.renderList();
      this.startStats();
      if (this.selected) void this.select(this.selected);
      else this.renderDetail(null);
    } catch (err) {
      if (gen !== this.gen) return;
      this.list.replaceChildren(el("p", { className: "srv-problem" }, errorText(err)));
    }
  }

  /** Forgets the list (the host changed). */
  reset() {
    this.stopStats();
    this.stats = [];
    this.folded.clear();
    this.loadedFor = "";
    this.containers = [];
    this.runtime = null;
    this.selected = null;
    this.gen++;
    this.renderDetail(null);
  }

  focus() {
    this.search.focus();
  }

  /** Reads CPU and memory now and every few seconds while the tab shows. */
  private startStats() {
    this.stopStats();
    void this.readStats();
    this.statsTimer = window.setInterval(() => void this.readStats(), STATS_EVERY_MS);
  }

  private stopStats() {
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    this.statsTimer = null;
  }

  private async readStats() {
    // Only while this tab is on screen, and one read at a time.
    if (this.statsBusy || !this.runtime || !this.root.isConnected || document.visibilityState !== "visible") return;
    if (!this.containers.some((c) => c.state === "running")) return;
    const host = this.ctx.host();
    const gen = this.gen;
    this.statsBusy = true;
    try {
      const r = await serverContainerStats(host, this.runtime, this.ctx.sudo());
      if (gen !== this.gen || this.ctx.host() !== host) return;
      this.stats = r.stats;
      this.paintStats();
    } catch {
      // Stats are extra: keep the list as it is and try again next time.
    } finally {
      this.statsBusy = false;
    }
  }

  /** Puts fresh numbers on the rows and the open container, without redrawing. */
  private paintStats() {
    for (const row of this.list.querySelectorAll<HTMLElement>(".srv-row")) {
      const c = this.containers.find((x) => x.name === row.dataset.name);
      const out = row.querySelector<HTMLElement>(".srv-row-stat");
      if (!c || !out) continue;
      const s = c.state === "running" ? statFor(c.id, this.stats) : null;
      out.textContent = s ? statText(s) : "";
      out.hidden = !s;
    }
    const c = this.containers.find((x) => x.name === this.selected);
    const cpu = this.detail.querySelector<HTMLElement>("[data-fact=cpu]");
    const mem = this.detail.querySelector<HTMLElement>("[data-fact=memory]");
    const s = c && c.state === "running" ? statFor(c.id, this.stats) : null;
    if (cpu) cpu.textContent = s ? `${s.cpu.toFixed(1)}%` : "…";
    if (mem) mem.textContent = s ? memoryText(s) : "…";
  }

  private renderList() {
    const c = containerCounts(this.containers);
    const words: Record<ContainerFilter, string> = { all: "All", running: "Running", stopped: "Stopped", problem: "Problems" };
    for (const [f, b] of this.filters) {
      b.textContent = `${words[f]} ${c[f]}`;
      b.classList.toggle("current", f === this.filter);
      b.classList.toggle("srv-chip-failed", f === "problem" && c.problem > 0);
      b.setAttribute("aria-pressed", String(f === this.filter));
    }
    const shown = filterContainers(this.containers, this.search.value, this.filter);
    if (!shown.length) {
      this.list.replaceChildren(el("p", { className: "muted srv-loading" }, !this.runtime ? "No container runtime." : this.containers.length ? "No container matches." : "No containers."));
      return;
    }
    const groups = groupContainers(shown);
    // Headers only when something belongs to a Compose project.
    const headed = groups.some((g) => g.project !== null);
    this.list.replaceChildren(
      ...groups.flatMap((g) => {
        const rows = (headed && this.folded.has(g.project ?? "")) ? [] : g.containers.map((x) => this.row(x));
        return headed ? [this.groupHeader(g.project, g.running, g.stopped), ...rows] : rows;
      }),
    );
  }

  private groupHeader(project: string | null, running: number, stopped: number): HTMLElement {
    const key = project ?? "";
    const open = !this.folded.has(key);
    const counts = [running ? `${running} running` : "", stopped ? `${stopped} stopped` : ""].filter(Boolean).join(" · ");
    const b = el(
      "button",
      { type: "button", className: "srv-group", title: project ? `Compose project ${project}` : "Containers in no Compose project" },
      el("span", { className: "srv-group-caret" }, open ? "▾" : "▸"),
      el("span", { className: "srv-group-name" }, project ?? "Other containers"),
      el("span", { className: "srv-group-count muted" }, counts),
    );
    b.setAttribute("aria-expanded", String(open));
    b.querySelector(".srv-group-caret")?.setAttribute("aria-hidden", "true");
    b.onclick = () => {
      if (open) this.folded.add(key);
      else this.folded.delete(key);
      this.renderList();
    };
    return b;
  }

  private row(x: Container): HTMLElement {
    const st = containerState(x);
    const s = x.state === "running" ? statFor(x.id, this.stats) : null;
    const stat = el("span", { className: "srv-row-stat muted", hidden: !s }, s ? statText(s) : "");
    stat.title = "CPU · memory";
    const row = el(
      "button",
      { type: "button", className: `srv-row${x.name === this.selected ? " current" : ""}`, role: "option" },
      el("span", { className: `srv-dot state-${st.kind}`, title: st.label }),
      el("span", { className: "srv-row-text" }, el("span", { className: "srv-row-name" }, x.name), el("span", { className: "srv-row-desc muted" }, x.image)),
      el("span", { className: "srv-row-end" }, el("span", { className: `srv-state state-${st.kind}` }, st.label), stat),
    );
    row.setAttribute("aria-selected", String(x.name === this.selected));
    row.dataset.name = x.name;
    row.onclick = () => void this.select(x.name);
    return row;
  }

  private onListKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...this.list.querySelectorAll<HTMLButtonElement>(".srv-row")];
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
      void this.select(next.dataset.name!);
    }
  }

  private async select(name: string) {
    this.selected = name;
    for (const r of this.list.querySelectorAll<HTMLElement>(".srv-row")) {
      const on = r.dataset.name === name;
      r.classList.toggle("current", on);
      r.setAttribute("aria-selected", String(on));
    }
    const listed = this.containers.find((c) => c.name === name);
    if (!listed || !this.runtime) return;
    const host = this.ctx.host();
    const gen = this.gen;
    this.renderDetail(listed, null, true);
    try {
      const d = await serverContainerDetails(host, this.runtime, name, this.ctx.sudo());
      if (gen !== this.gen || this.selected !== name) return;
      this.renderDetail(listed, d);
    } catch (err) {
      if (gen !== this.gen || this.selected !== name) return;
      this.renderDetail(listed, null, false, errorText(err));
    }
  }

  private renderDetail(c: Container | null, d: ContainerDetails | null = null, loading = false, problem?: string, result?: ActionResult) {
    if (!c) {
      this.detail.replaceChildren(el("div", { className: "srv-placeholder muted" }, icon("server", 28), el("p", {}, this.containers.length ? "Pick a container to see its status and logs." : "")));
      return;
    }
    const current = d ? { ...c, state: d.state } : c;
    const st = containerState(current);
    const buttons: HTMLElement[] = containerActions(current).map((a) => {
      const b = el("button", { type: "button", className: a.danger ? "srv-action risky" : "srv-action", disabled: !a.available || loading }, a.label);
      b.onclick = () => void this.change(c, d, a.action);
      return b;
    });
    if (this.openShell && enabled("container-shell")) {
      const pick = el("select", { className: "srv-select srv-shell-pick", disabled: current.state !== "running" || loading }, ...(["sh", "bash", "ash"] as const).map((s) => el("option", { value: s, selected: s === this.shell }, s)));
      pick.setAttribute("aria-label", "Shell");
      pick.onchange = () => (this.shell = pick.value as ContainerShell);
      const open = el("button", { type: "button", className: "srv-action risky", disabled: current.state !== "running" || loading, title: "A terminal inside the container" }, icon("terminal", 14), " Open shell");
      open.onclick = () => void this.shellIn(c, d);
      buttons.push(open, pick);
    }
    const facts = d ? containerFacts(d, c.status, c.ports) : ([["Image", c.image], ["Id", shortId(c.id)], ["Status", c.status], ...(c.ports ? [["Ports", c.ports]] : [])] as [string, string][]);
    const factList = el("dl", { className: "srv-facts" }, ...facts.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));
    if (current.state === "running") {
      const s = statFor(c.id, this.stats);
      const cpu = el("dd", {}, s ? `${s.cpu.toFixed(1)}%` : "…");
      const mem = el("dd", {}, s ? memoryText(s) : "…");
      cpu.dataset.fact = "cpu";
      mem.dataset.fact = "memory";
      factList.append(el("dt", {}, "CPU"), cpu, el("dt", {}, "Memory"), mem);
    }
    const logs = el("pre", { className: "srv-logs", tabIndex: 0 }, loading ? "" : "Reading logs…");
    logs.setAttribute("aria-label", `Logs of ${c.name}`);
    const ran = el("p", { className: "srv-ran muted" });
    const lines = el("select", { className: "srv-select" }, ...LOG_LINES.map((n) => el("option", { value: String(n), selected: n === this.lines }, `Last ${n}`)));
    lines.setAttribute("aria-label", "Lines");
    const again = el("button", { type: "button", className: "card-icon", title: "Read the logs again" }, icon("retry", 14));
    again.setAttribute("aria-label", "Read the logs again");
    const readLogs = () => void this.readLogs(c.name, logs, ran);
    lines.onchange = () => {
      this.lines = Number(lines.value);
      readLogs();
    };
    again.onclick = readLogs;
    this.detail.replaceChildren(
      el(
        "div",
        { className: "card-top" },
        el("span", { className: "avatar tunnel-kind" }, icon("server", 18)),
        el("div", { className: "card-heading" }, el("h2", { className: "card-name" }, c.name), el("span", { className: "card-address" }, `${this.runtime === "podman" ? "Podman" : "Docker"} container`)),
        el("span", { className: `srv-state big state-${st.kind}` }, loading ? "…" : st.label),
      ),
      ...(problem ? [el("p", { className: "srv-problem" }, problem)] : []),
      ...(result ? [resultBox(result)] : []),
      el("div", { className: "srv-buttons" }, ...buttons),
      factList,
      el("div", { className: "srv-logs-head" }, el("h3", {}, "Logs"), el("div", { className: "srv-logs-tools" }, lines, again)),
      logs,
      ran,
    );
    if (!loading) readLogs();
  }

  private async readLogs(name: string, out: HTMLElement, ran: HTMLElement) {
    const host = this.ctx.host();
    if (!this.runtime) return;
    out.textContent = "Reading logs…";
    out.classList.remove("srv-logs-problem");
    try {
      const r = await serverContainerLogs(host, this.runtime, name, this.lines, this.ctx.sudo());
      if (this.selected !== name || this.ctx.host() !== host) return;
      out.textContent = r.text.trim() ? r.text : "No log lines.";
      ran.textContent = `${r.truncated ? "Older lines left out. " : ""}Ran: ${r.command}`;
      out.scrollTop = out.scrollHeight;
    } catch (err) {
      if (this.selected !== name) return;
      out.textContent = errorText(err);
      out.classList.add("srv-logs-problem");
    }
  }

  /** Shows the exact command, asks, then opens the shell in a terminal tab. */
  private async shellIn(c: Container, d: ContainerDetails | null) {
    const host = this.ctx.host();
    const sudo = this.ctx.sudo();
    const runtime = this.runtime;
    const shell = this.shell;
    if (!runtime || !this.openShell) return;
    let command: string;
    try {
      command = await serverContainerShellCommand(runtime, c.name, shell, sudo);
    } catch (err) {
      this.renderDetail(c, d, false, errorText(err));
      return;
    }
    const q = shellConfirm(c, host);
    if (!(await confirmDialog(q.title, confirmBody(q.what, host, command, sudo, q.warning), q.button, true, true))) return;
    try {
      await this.openShell(host, runtime, c.name, shell, sudo);
    } catch (err) {
      if (this.selected === c.name) this.renderDetail(c, d, false, errorText(err));
    }
  }

  /** Shows the exact command, asks, then runs it and shows what happened. */
  private async change(c: Container, d: ContainerDetails | null, action: ContainerAction) {
    const host = this.ctx.host();
    const sudo = this.ctx.sudo();
    const runtime = this.runtime;
    if (!runtime) return;
    let command: string;
    try {
      command = await serverContainerCommand(action, runtime, c.name, sudo);
    } catch (err) {
      this.renderDetail(c, d, false, errorText(err));
      return;
    }
    const q = containerConfirm(action, c, host, d?.project ?? null);
    const danger = action !== "start";
    if (!(await confirmDialog(q.title, confirmBody(q.what, host, command, sudo, q.warning), q.button, danger, danger))) return;
    this.renderDetail(c, d, true);
    let result: ActionResult;
    try {
      result = await serverContainerAction(host, action, runtime, c.name, sudo);
    } catch (err) {
      this.renderDetail(c, d, false, errorText(err));
      return;
    }
    if (this.ctx.host() !== host) return;
    // Read the list and the status again, then show the result above them.
    try {
      const r = await serverContainers(host, sudo);
      this.containers = r.containers;
      this.renderList();
    } catch {
      // Keep the old list.
    }
    const fresh = this.containers.find((x) => x.name === c.name) ?? c;
    let details = d;
    try {
      details = await serverContainerDetails(host, runtime, c.name, sudo);
    } catch {
      // Show the result with the status we had.
    }
    if (this.selected === c.name) this.renderDetail(fresh, details, false, undefined, result);
  }
}
