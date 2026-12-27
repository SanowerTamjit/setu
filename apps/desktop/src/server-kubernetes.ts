// The Kubernetes tab of the Server view: a cluster as the kubectl on a
// saved host sees it: workloads, pods, one container's logs and events.
// Secrets, environments and arguments are never read. With the flag
// kubernetesChanges it can also restart, scale, delete a pod and forward a
// port, each after showing the exact command and asking.
// src-tauri/src/kubernetes.rs does the work.

import { confirmDialog, copyText, el, errorText } from "./dom";
import { enabled } from "./features";
import { icon } from "./icons";
import {
  serverKubeChange,
  serverKubeChangeCommand,
  serverKubeContexts,
  serverKubeEvents,
  serverKubeLogs,
  serverKubeNamespaces,
  serverKubePods,
  serverKubeWorkloads,
  tunnelStop,
  tunnelsList,
  type KubeChange,
  type KubeContexts,
  type KubeEvent,
  type KubeList,
  type KubeScope,
  type Pod,
  type PodContainer,
  type TunnelEntry,
  type Workload,
} from "./ipc";
import { askReplicas, openForwardDialog } from "./kubernetes-changes";
import {
  ageText,
  changeConfirm,
  containerText,
  defaultContainer,
  filterPods,
  filterWorkloads,
  forwardPorts,
  groupWorkloads,
  listedWorkloads,
  listStatus,
  podCounts,
  podFacts,
  podState,
  podsOf,
  sortEvents,
  startNamespace,
  workloadActions,
  workloadCounts,
  workloadFacts,
  workloadState,
  type KubeFilter,
  type KubeState,
  type KubeStatus,
} from "./kubernetes-model";
import { confirmBody, resultBox, type PaneContext } from "./server-panes";
import { DEFAULT_LOG_LINES, LOG_LINES } from "./server-model";

type View = "workloads" | "pods" | "events";
const VIEWS: [View, string][] = [
  ["workloads", "Workloads"],
  ["pods", "Pods"],
  ["events", "Events"],
];
const FILTERS: [KubeFilter, string][] = [
  ["all", "All"],
  ["healthy", "Healthy"],
  ["problem", "Problems"],
];
/** After a change the lists are read again this often, this many times, to follow it. */
const FOLLOW_MS = 3000;
const FOLLOW_TIMES = 5;
/** How often the state of a port-forward started here is asked for. */
const FORWARD_MS = 1000;

/** The namespace picker's value for "all of them"; not a possible name. */
const ALL = "*";

const podKey = (p: Pod) => `${p.namespace}/${p.name}`;
const workloadKey = (w: Workload) => `${w.kind}/${w.namespace}/${w.name}`;

export class KubernetesPane {
  readonly root: HTMLElement;
  private readonly contextPick: HTMLSelectElement;
  private readonly namespaceSlot: HTMLElement;
  private readonly viewButtons = new Map<View, HTMLButtonElement>();
  private readonly search: HTMLInputElement;
  private readonly chips: HTMLElement;
  private readonly filters = new Map<KubeFilter, HTMLButtonElement>();
  private readonly notes: HTMLElement;
  private readonly list: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly body: HTMLElement;
  private readonly eventsCard: HTMLElement;

  private contexts: KubeContexts | null = null;
  private context: string | null = null;
  private namespace: string | null = null;
  private namespaces: string[] | null = null;
  private view: View = "workloads";
  private filter: KubeFilter = "all";
  private workloads: KubeList<Workload> | null = null;
  private pods: KubeList<Pod> | null = null;
  private events: KubeList<KubeEvent> | null = null;
  private problems: Partial<Record<View, string>> = {};
  private workload: string | null = null;
  private pod: string | null = null;
  private lines = DEFAULT_LOG_LINES;
  private readonly folded = new Set<string>();
  /** What is going on, or why nothing could be read. Shown in place of the rows of every view. */
  private status: KubeStatus | null = null;
  /** The host's clusters or a cluster's namespaces are being read, so there is nothing to choose from yet. */
  private opening = false;
  /** The host and "Use sudo" the lists were read with. */
  private loadedFor = "";
  /** "Use sudo" as it was then: root's kubeconfig can give the same name to another cluster, so details and logs must be read the same way. */
  private sudo = false;
  /** Bumped on every host, context or namespace change and every reload, so a slow answer for an old one is dropped. */
  private gen = 0;
  /** Bumped on every log read, for the same reason. */
  private logGen = 0;
  private readonly rule: HTMLElement;
  /** How the last change went. Above the lists, because the person may have moved on when the answer comes. */
  private readonly outcome: HTMLElement;
  /** A change is running, so no other can start. */
  private changing = false;
  private forwardTimer: number | undefined;
  /** Whether the change buttons were on when last drawn. */
  private changes: boolean | undefined;

  constructor(
    private readonly ctx: PaneContext,
    /** Opens the Tunnels view; without it (or with tunnels off) there is no port-forward. */
    private readonly showTunnels?: () => void,
  ) {
    this.contextPick = el("select", { className: "srv-select" });
    this.contextPick.setAttribute("aria-label", "Cluster");
    this.contextPick.onchange = () => void this.openContext(this.contextPick.value);
    this.namespaceSlot = el("span", { className: "srv-kube-ns" });
    const views = el("div", { className: "srv-filters", role: "group" });
    views.setAttribute("aria-label", "What to list");
    for (const [v, label] of VIEWS) {
      const b = el("button", { type: "button", className: "srv-chip" }, label);
      b.onclick = () => this.showView(v);
      this.viewButtons.set(v, b);
      views.append(b);
    }
    this.rule = el("span", { className: "muted srv-count" });
    this.outcome = el("div", { className: "srv-kube-outcome", hidden: true });
    const bar = el(
      "div",
      { className: "srv-toolbar srv-kube-bar" },
      el("label", { className: "net-from" }, el("span", { className: "muted" }, "Cluster"), this.contextPick),
      el("label", { className: "net-from" }, el("span", { className: "muted" }, "Namespace"), this.namespaceSlot),
      views,
      this.rule,
    );
    this.search = el("input", { type: "search", className: "srv-search", spellcheck: false, autocomplete: "off" });
    this.search.oninput = () => this.renderList();
    this.chips = el("div", { className: "srv-filters", role: "group" });
    this.chips.setAttribute("aria-label", "Show");
    for (const [f] of FILTERS) {
      const b = el("button", { type: "button", className: "srv-chip" });
      b.onclick = () => {
        this.filter = f;
        this.renderList();
      };
      this.filters.set(f, b);
      this.chips.append(b);
    }
    this.notes = el("div", { className: "srv-message srv-kube-notes" });
    this.list = el("div", { className: "srv-list", role: "listbox" });
    this.list.onkeydown = (e) => this.onListKey(e);
    this.detail = el("section", { className: "host-card srv-detail" });
    this.body = el("div", { className: "srv-body" }, el("div", { className: "host-card srv-side" }, this.search, this.chips, this.list), this.detail);
    this.eventsCard = el("section", { className: "host-card srv-pane" });
    this.root = el("div", { className: "srv-kube" }, bar, this.outcome, this.notes, this.body);
    this.markViews();
    this.renderNamespace();
    this.renderRule();
  }

  private renderRule() {
    const changes = enabled("kubernetesChanges");
    // Turned on or off in Settings since: show or hide the buttons.
    if (this.changes !== undefined && this.changes !== changes) this.renderDetail();
    this.changes = changes;
    this.rule.textContent = changes ? "Changes ask first" : "Read-only";
    this.rule.title = `Setu never reads Secrets, or a container's environment or arguments.${changes ? "" : " To restart, scale, delete pods or forward ports, turn on Kubernetes changes in Settings → Features."}`;
  }

  /** Reads the clusters this host knows, unless they are already here. */
  async load(force = false) {
    this.renderRule();
    const host = this.ctx.host();
    const sudo = this.ctx.sudo();
    const key = `${sudo ? "sudo" : "user"} ${host}`;
    if (!host || (!force && this.loadedFor === key)) return;
    // Reading again keeps the cluster and namespace that are open.
    const again = this.loadedFor === key ? this.context : null;
    const namespace = this.namespace;
    this.loadedFor = key;
    this.sudo = sudo;
    const gen = ++this.gen;
    this.forget();
    this.contexts = null;
    this.opening = true;
    this.contextPick.disabled = true;
    this.renderNamespace();
    this.say(`Looking for kubectl on ${host}…`);
    let found: KubeContexts;
    try {
      found = await serverKubeContexts(host, sudo);
    } catch (err) {
      if (gen !== this.gen) return;
      this.context = null;
      this.namespace = null;
      this.opening = false;
      this.renderContexts();
      this.renderNamespace();
      this.say(errorText(err), true);
      return;
    }
    if (gen !== this.gen) return;
    this.contexts = found;
    const known = (name: string | null) => (name !== null && found.contexts.some((c) => c.name === name) ? name : null);
    const open = known(again) ?? known(found.current) ?? (found.contexts.length === 1 ? found.contexts[0].name : null);
    this.context = open;
    this.renderContexts();
    if (open) {
      await this.openContext(open, open === again ? { namespace } : undefined);
      return;
    }
    this.namespace = null;
    this.opening = false;
    this.renderNamespace();
    this.say(this.nothingOpen(host, found));
  }

  /** Why no cluster is open. */
  private nothingOpen(host: string, found: KubeContexts): string {
    if (!found.tool) return `${host} has neither kubectl nor k3s. Setu reads clusters with the kubectl already on the server; it installs nothing.`;
    if (found.contexts.length) return "Pick a cluster above.";
    if (found.skipped) return "The kubeconfig on this server only has contexts whose names Setu cannot use (letters, digits and . _ : / @ - only).";
    return `kubectl is on ${host}, but this user has no cluster set up (no kubeconfig in ~/.kube/config). If the cluster belongs to root, turn on Use sudo.`;
  }

  /** Forgets everything (the host changed). */
  reset() {
    this.gen++;
    this.loadedFor = "";
    this.opening = false;
    this.contexts = null;
    this.context = null;
    this.namespace = null;
    this.namespaces = null;
    this.folded.clear();
    this.search.value = "";
    this.filter = "all";
    this.workload = null;
    this.pod = null;
    this.showOutcome();
    this.forget();
    this.renderContexts();
    this.renderNamespace();
    this.say("");
  }

  /** Shows what is going on (or went wrong) in place of whatever was listed, in every view. */
  private say(text: string, problem = false) {
    this.status = { text, problem };
    this.render();
  }

  private statusLine(s: KubeStatus): HTMLElement {
    return el("p", { className: s.problem ? "srv-problem" : "muted srv-loading" }, s.text);
  }

  /** Drops what was read, but not what is chosen. */
  private forget() {
    this.logGen++;
    this.workloads = null;
    this.pods = null;
    this.events = null;
    this.problems = {};
    this.renderNotes();
  }

  private scope(): KubeScope | null {
    const tool = this.contexts?.tool;
    return tool && this.context ? { host: this.ctx.host(), tool, context: this.context, sudo: this.sudo } : null;
  }

  /** Opens a cluster: its namespaces first, then what is in the one to start with. */
  private async openContext(name: string, keep?: { namespace: string | null }) {
    const chosen = this.contexts?.contexts.find((c) => c.name === name);
    if (!chosen) return;
    const gen = ++this.gen;
    if (!keep) {
      this.workload = null;
      this.pod = null;
      this.folded.clear();
    }
    this.context = name;
    // The last cluster's namespaces must not be offered for this one.
    this.namespace = keep ? keep.namespace : chosen.namespace;
    this.namespaces = null;
    this.opening = true;
    this.forget();
    this.renderContexts();
    this.renderNamespace();
    this.say(`Opening ${name}…`);
    const scope = this.scope();
    if (!scope) return;
    try {
      const r = await serverKubeNamespaces(scope);
      if (gen !== this.gen) return;
      // None listed means this login may not list them; it may still read its own.
      this.namespaces = r.items.length ? r.items.map((n) => n.name) : null;
    } catch (err) {
      if (gen !== this.gen) return;
      this.opening = false;
      this.renderNamespace();
      this.say(errorText(err), true);
      return;
    }
    this.opening = false;
    this.namespace = keep ? keep.namespace : startNamespace(chosen, this.namespaces !== null);
    this.renderNamespace();
    await this.read();
  }

  /** Reads the namespace's workloads and pods, and its events when they show. */
  private async read() {
    const scope = this.scope();
    if (!scope) return;
    const gen = ++this.gen;
    const namespace = this.namespace;
    this.forget();
    this.say(`Reading ${namespace ?? "all namespaces"}…`);
    const [w, p] = await Promise.allSettled([serverKubeWorkloads(scope, namespace), serverKubePods(scope, namespace)]);
    if (gen !== this.gen) return;
    this.status = null;
    if (w.status === "fulfilled") this.workloads = w.value;
    else this.problems.workloads = errorText(w.reason);
    if (p.status === "fulfilled") this.pods = p.value;
    else this.problems.pods = errorText(p.reason);
    this.render();
    if (this.view === "events") void this.readEvents();
  }

  private async readEvents() {
    const scope = this.scope();
    // While something else is being read, `read` asks for the events after it.
    if (!scope || this.status || this.events || this.problems.events) return;
    const gen = this.gen;
    try {
      const r = await serverKubeEvents(scope, this.namespace, null);
      if (gen !== this.gen) return;
      this.events = r;
    } catch (err) {
      if (gen !== this.gen) return;
      this.problems.events = errorText(err);
    }
    if (this.view === "events") this.renderEvents();
    this.renderNotes();
  }

  private showView(v: View) {
    if (this.view !== v) {
      this.search.value = "";
      this.filter = "all";
    }
    this.view = v;
    this.markViews();
    this.render();
    if (v === "events") void this.readEvents();
  }

  private markViews() {
    for (const [v, b] of this.viewButtons) {
      b.classList.toggle("current", v === this.view);
      b.setAttribute("aria-pressed", String(v === this.view));
    }
    this.search.placeholder = this.view === "pods" ? "Filter by name, node, status or image" : "Filter by name, kind or image";
    this.list.setAttribute("aria-label", this.view === "pods" ? "Pods" : "Workloads");
    this.root.replaceChild(this.view === "events" ? this.eventsCard : this.body, this.root.lastElementChild!);
  }

  private renderContexts() {
    const all = this.contexts?.contexts ?? [];
    this.contextPick.replaceChildren(
      ...(this.context === null ? [el("option", { value: "" }, all.length ? "Pick a cluster" : "None")] : []),
      ...all.map((c) => el("option", { value: c.name, selected: c.name === this.context, title: c.cluster }, c.name)),
    );
    this.contextPick.disabled = !all.length;
  }

  /** A list of namespaces, or a box to type one when this login may not list them. */
  private renderNamespace() {
    const go = (value: string | null) => {
      if (value === this.namespace) return;
      this.namespace = value;
      this.workload = null;
      this.pod = null;
      void this.read();
    };
    if (this.opening) {
      const wait = el("select", { className: "srv-select", disabled: true }, el("option", {}, "Reading…"));
      wait.setAttribute("aria-label", "Namespace");
      this.namespaceSlot.replaceChildren(wait);
      return;
    }
    if (this.namespaces || !this.context) {
      const names = this.namespaces ?? [];
      const listed = this.namespace !== null && !names.includes(this.namespace) ? [this.namespace, ...names] : names;
      const pick = el(
        "select",
        { className: "srv-select", disabled: !this.namespaces },
        el("option", { value: ALL, selected: this.namespace === null }, "All namespaces"),
        ...listed.map((n) => el("option", { value: n, selected: n === this.namespace }, n)),
      );
      pick.setAttribute("aria-label", "Namespace");
      pick.onchange = () => go(pick.value === ALL ? null : pick.value);
      this.namespaceSlot.replaceChildren(pick);
      return;
    }
    const box = el("input", { type: "text", className: "srv-search", value: this.namespace ?? "", spellcheck: false, autocomplete: "off", title: "This login may not list namespaces: type the one it may read and press Enter" });
    box.setAttribute("aria-label", "Namespace");
    box.onchange = () => {
      if (box.value.trim()) go(box.value.trim());
    };
    this.namespaceSlot.replaceChildren(box);
  }

  /** What could not be read, or was left out, above the list. */
  private renderNotes() {
    const now = this.view === "events" ? this.events : this.view === "pods" ? this.pods : this.workloads;
    const notes = [
      now?.note ?? "",
      now?.truncated ? "There is more here than Setu lists. Pick one namespace to see all of it." : "",
      this.contexts?.skipped && this.contexts.contexts.length ? `${this.contexts.skipped === 1 ? "One cluster is" : `${this.contexts.skipped} clusters are`} not listed: Setu cannot use the context's name.` : "",
    ].filter(Boolean);
    this.notes.replaceChildren(...notes.map((n) => el("p", { className: "muted srv-kube-note" }, n)));
  }

  private render() {
    this.renderNotes();
    if (this.view === "events") {
      this.renderEvents();
      return;
    }
    this.renderList();
    this.renderDetail();
  }

  private renderDetail() {
    if (this.view === "pods") {
      const p = this.pods?.items.find((x) => podKey(x) === this.pod);
      if (p) this.renderPod(p);
      else this.placeholder(this.pods?.items.length ? "Pick a pod to see its containers, logs and events." : "");
      return;
    }
    const w = this.workloads?.items.find((x) => workloadKey(x) === this.workload);
    if (w) this.renderWorkload(w);
    else this.placeholder(this.workloads?.items.length ? "Pick a workload to see its pods." : "");
  }

  private placeholder(text: string) {
    this.logGen++;
    this.detail.replaceChildren(el("div", { className: "srv-placeholder muted" }, icon("server", 28), el("p", {}, text)));
  }

  private renderList() {
    const pods = this.view === "pods";
    const all = this.workloads?.items ?? [];
    const listed = listedWorkloads(all);
    const counts = pods ? podCounts(this.pods?.items ?? []) : workloadCounts(listed, all);
    for (const [f, label] of FILTERS) {
      const b = this.filters.get(f)!;
      b.textContent = `${label} ${counts[f]}`;
      b.classList.toggle("current", f === this.filter);
      b.classList.toggle("srv-chip-failed", f === "problem" && counts.problem > 0);
      b.setAttribute("aria-pressed", String(f === this.filter));
    }
    const status = listStatus(this.status, this.problems[this.view], pods ? this.pods : this.workloads);
    if (status) {
      this.list.replaceChildren(this.statusLine(status));
      return;
    }
    const where = this.namespace ?? "this cluster";
    if (pods) {
      const shown = filterPods(this.pods?.items ?? [], this.search.value, this.filter);
      this.list.replaceChildren(...(shown.length ? shown.map((p) => this.podRow(p, podKey(p) === this.pod)) : [this.nothing(counts.all, `No pods in ${where}.`, "No pod matches.")]));
      return;
    }
    const shown = filterWorkloads(listed, this.search.value, this.filter, all);
    if (!shown.length) {
      this.list.replaceChildren(this.nothing(counts.all, `No workloads in ${where}.`, "No workload matches."));
      return;
    }
    this.list.replaceChildren(
      ...groupWorkloads(shown).flatMap((g) => {
        const open = !this.folded.has(g.kind);
        const header = el(
          "button",
          { type: "button", className: "srv-group" },
          el("span", { className: "srv-group-caret" }, open ? "▾" : "▸"),
          el("span", { className: "srv-group-name" }, g.kind),
          el("span", { className: "srv-group-count muted" }, String(g.items.length)),
        );
        header.setAttribute("aria-expanded", String(open));
        header.querySelector(".srv-group-caret")?.setAttribute("aria-hidden", "true");
        header.onclick = () => {
          if (open) this.folded.add(g.kind);
          else this.folded.delete(g.kind);
          this.renderList();
        };
        return [header, ...(open ? g.items.map((w) => this.workloadRow(w)) : [])];
      }),
    );
  }

  private nothing(total: number, none: string, noMatch: string): HTMLElement {
    return el("p", { className: "muted srv-loading" }, total ? noMatch : none);
  }

  private row(key: string, name: string, desc: string, st: KubeState, current: boolean, pick: () => void, extra = ""): HTMLElement {
    const b = el(
      "button",
      { type: "button", className: `srv-row${current ? " current" : ""}` },
      el("span", { className: `srv-dot state-${st.kind}`, title: st.label }),
      el("span", { className: "srv-row-text" }, el("span", { className: "srv-row-name", title: name }, name), el("span", { className: "srv-row-desc muted" }, desc)),
      el("span", { className: "srv-row-end" }, el("span", { className: `srv-state state-${st.kind}` }, st.label), ...(extra ? [el("span", { className: "srv-row-stat muted" }, extra)] : [])),
    );
    b.dataset.key = key;
    b.onclick = pick;
    return b;
  }

  /** `current` null: a row outside the list box (a workload's pods). */
  private podRow(p: Pod, current: boolean | null): HTMLElement {
    const desc = [this.namespace === null ? p.namespace : "", p.node ? `on ${p.node}` : "", ageText(p.created)].filter(Boolean).join(" · ");
    const again = p.restarts ? `${p.restarts} restart${p.restarts === 1 ? "" : "s"}` : "";
    const b = this.row(podKey(p), p.name, desc, podState(p), !!current, () => this.openPod(podKey(p)), again);
    if (current !== null) this.asOption(b, current);
    return b;
  }

  private workloadRow(w: Workload): HTMLElement {
    const key = workloadKey(w);
    const desc = [this.namespace === null ? w.namespace : "", w.schedule ?? w.images.join(", ")].filter(Boolean).join(" · ");
    const current = key === this.workload;
    const b = this.row(key, w.name, desc, workloadState(w, this.workloads?.items ?? []), current, () => {
      this.workload = key;
      this.markRows(key);
      this.renderDetail();
    });
    return this.asOption(b, current);
  }

  private asOption(b: HTMLElement, current: boolean): HTMLElement {
    b.setAttribute("role", "option");
    b.setAttribute("aria-selected", String(current));
    return b;
  }

  private markRows(key: string) {
    for (const r of this.list.querySelectorAll<HTMLElement>(".srv-row")) {
      const on = r.dataset.key === key;
      r.classList.toggle("current", on);
      r.setAttribute("aria-selected", String(on));
      if (on) r.scrollIntoView({ block: "nearest" });
    }
  }

  private openPod(key: string) {
    this.pod = key;
    if (this.view !== "pods") {
      this.showView("pods");
      this.markRows(key);
      return;
    }
    this.markRows(key);
    this.renderDetail();
  }

  private onListKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...this.list.querySelectorAll<HTMLButtonElement>(".srv-row")];
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
      next.click();
    }
  }

  private heading(name: string, what: string, st: KubeState): HTMLElement {
    return el(
      "div",
      { className: "card-top" },
      el("span", { className: "avatar tunnel-kind" }, icon("server", 18)),
      el("div", { className: "card-heading" }, el("h2", { className: "card-name" }, name), el("span", { className: "card-address" }, what)),
      el("span", { className: `srv-state big state-${st.kind}` }, st.label),
    );
  }

  private factList(facts: [string, string][]): HTMLElement {
    return el("dl", { className: "srv-facts" }, ...facts.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));
  }

  private renderWorkload(w: Workload) {
    this.logGen++;
    const all = this.workloads?.items ?? [];
    const pods = filterPods(podsOf(w, this.pods?.items ?? [], all), "", "all");
    const none = this.problems.pods ?? (this.pods?.truncated ? "None of its pods are in the part of the list Setu read. Pick its namespace to see them." : w.wanted ? "No pods yet. The events may say why." : "No pods.");
    this.detail.replaceChildren(
      this.heading(w.name, `${w.kind} in ${w.namespace}`, workloadState(w, all)),
      ...this.workloadButtons(w, pods),
      this.factList(workloadFacts(w)),
      el("div", { className: "srv-logs-head" }, el("h3", {}, `Pods${pods.length ? ` (${pods.length})` : ""}`)),
      pods.length ? el("div", { className: "srv-kube-pods" }, ...pods.map((p) => this.podRow(p, null))) : el("p", { className: "muted srv-why" }, none),
    );
  }

  // ---- Changes ----

  private action(label: string, risky: boolean, run: () => void): HTMLElement {
    const b = el("button", { type: "button", className: risky ? "srv-action risky" : "srv-action", disabled: this.changing }, label);
    b.dataset.role = label;
    b.onclick = run;
    return b;
  }

  private buttonRow(buttons: HTMLElement[]): HTMLElement[] {
    return enabled("kubernetesChanges") && buttons.length ? [el("div", { className: "srv-buttons" }, ...buttons)] : [];
  }

  private workloadButtons(w: Workload, pods: Pod[]): HTMLElement[] {
    const can = workloadActions(w);
    return this.buttonRow([
      ...(can.restart ? [this.action("Restart", true, () => void this.change(w, { action: "restart" }))] : []),
      ...(can.scale ? [this.action("Scale…", false, () => void this.scale(w))] : []),
      ...(can.forward && this.canForward() ? [this.action("Forward a port…", false, () => void this.forward(w.kind as "Deployment" | "StatefulSet", w, forwardPorts(pods)))] : []),
    ]);
  }

  /** The part of an open pod that a change can alter. */
  private podTop(p: Pod): HTMLElement[] {
    return [this.heading(p.name, `Pod in ${p.namespace}`, podState(p)), ...this.podButtons(p)];
  }

  private podButtons(p: Pod): HTMLElement[] {
    return this.buttonRow([
      ...(p.status === "Running" && this.canForward() ? [this.action("Forward a port…", false, () => void this.forward("Pod", p, forwardPorts([p])))] : []),
      ...(p.status === "Terminating" ? [] : [this.action("Delete pod", true, () => void this.change(p, { action: "delete" }))]),
    ]);
  }

  private canForward(): boolean {
    return !!this.showTunnels && enabled("tunnels");
  }

  /** Shows `what` above the lists, with a button to put it away; nothing clears it. */
  private showOutcome(...what: HTMLElement[]) {
    window.clearTimeout(this.forwardTimer);
    this.forwardTimer = undefined;
    const close = el("button", { type: "button", className: "card-icon", title: "Dismiss" }, icon("close", 14));
    close.setAttribute("aria-label", "Dismiss");
    close.onclick = () => this.showOutcome();
    this.outcome.hidden = !what.length;
    this.outcome.replaceChildren(...(what.length ? [el("div", { className: "srv-kube-outcome-body" }, ...what), close] : []));
  }

  private async scale(w: Workload) {
    const scope = this.scope();
    const to = await askReplicas(w);
    if (to !== null && scope) await this.change(w, { action: "scale", from: w.wanted, to }, scope);
  }

  /** Shows the exact command, asks, then runs it and says how it went. */
  private async change(o: Workload | Pod, c: KubeChange, scope = this.scope()) {
    if (!scope || this.changing) return;
    const object = { kind: "kind" in o ? o.kind : ("Pod" as const), namespace: o.namespace, name: o.name };
    let command: string;
    try {
      command = await serverKubeChangeCommand(scope, object, c);
    } catch (err) {
      this.showOutcome(el("p", { className: "srv-problem" }, errorText(err)));
      return;
    }
    const q = changeConfirm(c, o, scope);
    if (!(await confirmDialog(q.title, confirmBody(q.what, scope.host, command, scope.sudo, q.warning), q.button, q.danger, q.danger))) return;
    if (this.changing) return;
    this.changing = true;
    const on = el("p", { className: "muted net-small" }, `On ${scope.host}, cluster ${scope.context}`);
    this.showOutcome(el("p", { className: "muted" }, `${q.button}: ${o.name}…`), on);
    this.refreshButtons();
    let ok = false;
    try {
      const r = await serverKubeChange(scope, object, c);
      ok = r.ok;
      this.showOutcome(resultBox(r), on);
    } catch (err) {
      this.showOutcome(el("p", { className: "srv-problem" }, errorText(err)), el("code", { className: "srv-command small" }, command), on);
    } finally {
      this.changing = false;
    }
    this.refreshButtons();
    const now = this.scope();
    if (now?.host === scope.host && now.context === scope.context && now.sudo === scope.sudo) void this.follow(ok ? FOLLOW_TIMES : 1);
  }

  private refreshButtons() {
    for (const b of this.detail.querySelectorAll<HTMLButtonElement>(".srv-buttons > .srv-action")) b.disabled = this.changing;
  }

  /** Reads the lists again a few times without clearing them, to follow a change. */
  private async follow(times: number) {
    const gen = this.gen;
    for (let i = 0; i < times; i++) {
      if (i) await new Promise((r) => window.setTimeout(r, FOLLOW_MS));
      const scope = this.scope();
      if (gen !== this.gen || !scope || !this.root.isConnected || document.visibilityState !== "visible") return;
      const [w, p] = await Promise.allSettled([serverKubeWorkloads(scope, this.namespace), serverKubePods(scope, this.namespace)]);
      if (gen !== this.gen) return;
      if (w.status === "fulfilled") this.workloads = w.value;
      if (p.status === "fulfilled") this.pods = p.value;
      if (this.view === "events") continue;
      this.keepFocus(() => {
        this.renderNotes();
        this.renderList();
        // An open pod keeps its logs on screen: reading them again is a new read of the cluster.
        // One made anew under the same name (a StatefulSet's) is another pod.
        const open = this.view === "pods" ? this.pods?.items.find((x) => podKey(x) === this.pod) : undefined;
        const top = this.detail.querySelector<HTMLElement>(".srv-kube-top");
        if (open && top && top.dataset.created === (open.created ?? "")) top.replaceChildren(...this.podTop(open));
        else this.renderDetail();
      });
    }
  }

  /** Draws again without losing the row or button that has the keyboard. */
  private keepFocus(draw: () => void) {
    const at = document.activeElement as HTMLElement | null;
    const [key, role] = this.root.contains(at) ? [at?.dataset.key, at?.dataset.role] : [];
    draw();
    const again = key ? `[data-key="${CSS.escape(key)}"]` : role ? `[data-role="${CSS.escape(role)}"]` : null;
    if (again && !this.root.contains(document.activeElement)) this.root.querySelector<HTMLElement>(again)?.focus();
  }

  private async forward(kind: "Pod" | "Deployment" | "StatefulSet", o: Workload | Pod, ports: number[]) {
    const scope = this.scope();
    if (!scope) return;
    const { host, tool, context, sudo } = scope;
    const id = await openForwardDialog(host, { tool, context, namespace: o.namespace, kind, name: o.name, sudo }, ports);
    if (id) this.watchForward(id);
  }

  /** Shows how a port-forward started here is doing, until it is put away. */
  private watchForward(id: string) {
    let drawn = "";
    const draw = (t: TunnelEntry) => {
      const { phase, message } = t.status;
      const text = JSON.stringify([phase, message, t.status.listening]);
      if (text === drawn) return;
      drawn = text;
      // Where it listens now: a port changed since then applies at the next start.
      const address = `localhost:${t.status.listening?.split(":").pop() ?? t.bindPort}`;
      const button = (label: string, run: () => void) => {
        const b = el("button", { type: "button", className: "srv-action" }, label);
        b.onclick = run;
        return b;
      };
      const live = phase === "running" || phase === "connecting" || phase === "reconnecting";
      const head = phase === "running" ? `${address} reaches port ${t.targetPort} of ${t.kube?.name}.` : phase === "failed" ? "The port-forward stopped." : phase === "stopped" ? "Port-forward stopped." : `Opening ${address}…`;
      this.showOutcome(
        el(
          "div",
          { className: `net-result ${phase === "failed" ? "bad" : phase === "running" ? "good" : ""} srv-result`, role: "status" },
          el("p", { className: "net-headline" }, head),
          el("code", { className: "srv-command small" }, t.summary),
          ...(message ? [el("p", { className: "net-small" }, message)] : []),
          el(
            "div",
            { className: "srv-buttons" },
            ...(phase === "running" ? [button("Copy address", () => void copyText(address))] : []),
            ...(live ? [button("Stop", () => void tunnelStop(id))] : []),
            button("Open Tunnels", () => this.showTunnels?.()),
          ),
        ),
      );
    };
    const look = async () => {
      const mine = this.forwardTimer;
      const again = (ms: number) => (this.forwardTimer = window.setTimeout(() => void look(), ms));
      if (!this.root.isConnected || document.visibilityState !== "visible") return void again(FORWARD_MS);
      const list = await tunnelsList().catch(() => null);
      // Put away, or replaced by something newer, while it was asked.
      if (mine !== this.forwardTimer) return;
      const t = list?.tunnels.find((x) => x.id === id);
      if (list && !list.problem && !t) return this.showOutcome();
      if (t) draw(t);
      // It can be started again from the Tunnels view.
      again(t?.status.phase === "stopped" || t?.status.phase === "failed" ? FORWARD_MS * 3 : FORWARD_MS);
    };
    this.showOutcome(el("p", { className: "muted" }, "Starting the port-forward…"));
    this.forwardTimer = window.setTimeout(() => void look(), 200);
  }

  private containerRow(c: PodContainer): HTMLElement {
    const done = c.state === "terminated" && c.exitCode === 0;
    const kind = c.state === "running" ? (c.ready || c.kind === "init" ? "running" : "busy") : done || !c.state ? "stopped" : c.state === "waiting" && /^(PodInitializing|ContainerCreating)$/.test(c.reason ?? "") ? "busy" : "failed";
    const what = { main: "", init: "runs first · ", sidecar: "sidecar · " }[c.kind];
    return el(
      "div",
      { className: "srv-kube-container" },
      el("span", { className: `srv-dot state-${kind}` }),
      el("span", { className: "srv-row-text" }, el("span", { className: "srv-row-name" }, c.name), el("span", { className: "srv-row-desc muted", title: c.image }, `${what}${c.image}`)),
      el("span", { className: "srv-row-end" }, el("span", {}, containerText(c)), ...(c.restarts ? [el("span", { className: "srv-row-stat muted" }, `${c.restarts} restart${c.restarts === 1 ? "" : "s"}`)] : [])),
    );
  }

  private renderPod(p: Pod) {
    const logs = el("pre", { className: "srv-logs", tabIndex: 0 }, "Reading logs…");
    logs.setAttribute("aria-label", `Logs of ${p.name}`);
    const ran = el("p", { className: "srv-ran muted" });
    const first = defaultContainer(p);
    const which = el("select", { className: "srv-select" }, ...p.containers.map((c) => el("option", { value: c.name, selected: c.name === first }, c.name)));
    which.setAttribute("aria-label", "Container");
    const lines = el("select", { className: "srv-select" }, ...LOG_LINES.map((n) => el("option", { value: String(n), selected: n === this.lines }, `Last ${n}`)));
    lines.setAttribute("aria-label", "Lines");
    const before = el("input", { type: "checkbox" });
    const beforeLabel = el("label", { className: "srv-sudo muted", title: "The logs of the run before this container last restarted, which often say why it crashed" }, before, el("span", {}, "Before last restart"));
    const again = el("button", { type: "button", className: "card-icon", title: "Read the logs again" }, icon("retry", 14));
    again.setAttribute("aria-label", "Read the logs again");
    const read = () => {
      const restarted = !!p.containers.find((c) => c.name === which.value)?.restarts;
      before.disabled = !restarted;
      if (!restarted) before.checked = false;
      void this.readLogs(p, which.value, before.checked, logs, ran);
    };
    which.onchange = read;
    before.onchange = read;
    again.onclick = read;
    lines.onchange = () => {
      this.lines = Number(lines.value);
      read();
    };
    const top = el("div", { className: "srv-kube-top" }, ...this.podTop(p));
    top.dataset.created = p.created ?? "";
    const events = el("div", { className: "srv-kube-events" }, el("p", { className: "muted srv-why" }, "Reading events…"));
    this.detail.replaceChildren(
      top,
      this.factList(podFacts(p)),
      el("div", { className: "srv-logs-head" }, el("h3", {}, "Containers")),
      el("div", { className: "srv-kube-containers" }, ...p.containers.map((c) => this.containerRow(c))),
      el("div", { className: "srv-logs-head" }, el("h3", {}, "Logs"), el("div", { className: "srv-logs-tools" }, which, beforeLabel, lines, again)),
      logs,
      ran,
      el("div", { className: "srv-logs-head" }, el("h3", {}, "Events")),
      events,
    );
    if (first) read();
    else logs.textContent = "This pod has no containers yet.";
    void this.readPodEvents(p, events);
  }

  private async readLogs(p: Pod, container: string, previous: boolean, out: HTMLElement, ran: HTMLElement) {
    const scope = this.scope();
    if (!scope) return;
    const gen = ++this.logGen;
    out.textContent = "Reading logs…";
    out.classList.remove("srv-logs-problem");
    ran.textContent = "";
    try {
      const r = await serverKubeLogs(scope, p.namespace, p.name, container, this.lines, previous);
      if (gen !== this.logGen) return;
      out.textContent = r.text.trim() ? r.text : "No log lines.";
      ran.textContent = `${r.note ? `${r.note} ` : ""}${r.truncated ? "Older lines left out. " : ""}Ran: ${r.command}`;
      out.scrollTop = out.scrollHeight;
    } catch (err) {
      if (gen !== this.logGen) return;
      out.textContent = errorText(err);
      out.classList.add("srv-logs-problem");
    }
  }

  private async readPodEvents(p: Pod, out: HTMLElement) {
    const scope = this.scope();
    if (!scope) return;
    try {
      const r = await serverKubeEvents(scope, p.namespace, p.name);
      const list = sortEvents(r.items.filter((e) => e.object === `Pod/${p.name}`)).slice(0, 20);
      out.replaceChildren(...(list.length ? list.map((e) => this.eventRow(e, false)) : [el("p", { className: "muted srv-why" }, "No recent events. Clusters usually keep them for an hour.")]));
    } catch (err) {
      out.replaceChildren(el("p", { className: "srv-problem" }, errorText(err)));
    }
  }

  private eventRow(e: KubeEvent, full: boolean): HTMLElement {
    const what = full ? [this.namespace === null ? e.namespace : "", e.object].filter(Boolean).join(" · ") : "";
    return el(
      "div",
      { className: "srv-kube-event" },
      el("span", { className: `srv-dot state-${e.warning ? "failed" : "stopped"}`, title: e.warning ? "Warning" : "Normal" }),
      el("div", { className: "srv-kube-event-text" }, el("strong", {}, `${e.warning ? "Warning: " : ""}${e.reason}`), ...(what ? [el("span", { className: "muted" }, ` ${what}`)] : []), el("p", {}, e.message)),
      el("span", { className: "muted srv-kube-event-when" }, [e.count > 1 ? `×${e.count}` : "", ageText(e.last)].filter(Boolean).join(" · ")),
    );
  }

  private renderEvents() {
    const status = listStatus(this.status, this.problems.events, this.events);
    if (status) {
      this.eventsCard.replaceChildren(this.statusLine(status));
      return;
    }
    const list = sortEvents(this.events?.items ?? []);
    this.eventsCard.replaceChildren(
      ...(list.length
        ? [el("div", { className: "srv-kube-events" }, ...list.map((e) => this.eventRow(e, true)))]
        : [el("p", { className: "muted srv-loading" }, `No recent events in ${this.namespace ?? "this cluster"}. Clusters usually keep them for an hour.`)]),
    );
  }
}
