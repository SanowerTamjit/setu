// Containers logic that needs no DOM: a container's state in words, which
// changes make sense, filtering, the facts shown and the question asked
// before a change. server-containers.ts draws it.

import type { Container, ContainerAction, ContainerDetails, ContainerStat } from "./ipc";
import type { StateKind } from "./server-model";

export type ContainerFilter = "all" | "running" | "stopped" | "problem";

/** The exit code in "Exited (137) 5 minutes ago", if there is one. */
function exitOf(status: string): number | null {
  const m = /^Exited \((-?\d+)\)/i.exec(status.trim());
  return m ? Number(m[1]) : null;
}

/** The kind of state, for its colour, and a short label. */
export function containerState(c: Pick<Container, "state" | "status" | "health">): { kind: StateKind; label: string } {
  switch (c.state) {
    case "running":
      if (c.health === "unhealthy") return { kind: "failed", label: "Unhealthy" };
      if (c.health === "starting") return { kind: "busy", label: "Starting" };
      return { kind: "running", label: c.health === "healthy" ? "Running, healthy" : "Running" };
    case "exited": {
      const code = exitOf(c.status);
      if (code === null) return { kind: "stopped", label: "Stopped" };
      return { kind: code === 0 ? "stopped" : "failed", label: `Stopped (exit ${code})` };
    }
    case "restarting":
      return { kind: "busy", label: "Restarting" };
    case "created":
      return { kind: "stopped", label: "Created, not started" };
    case "paused":
      return { kind: "other", label: "Paused" };
    case "removing":
      return { kind: "busy", label: "Being removed" };
    case "dead":
      return { kind: "failed", label: "Dead" };
    default:
      return { kind: "other", label: "Unknown" };
  }
}

function matches(c: Container, f: ContainerFilter): boolean {
  const k = containerState(c).kind;
  if (f === "running") return c.state === "running";
  if (f === "stopped") return c.state !== "running";
  if (f === "problem") return k === "failed";
  return true;
}

export function containerCounts(list: Container[]): Record<ContainerFilter, number> {
  return {
    all: list.length,
    running: list.filter((c) => matches(c, "running")).length,
    stopped: list.filter((c) => matches(c, "stopped")).length,
    problem: list.filter((c) => matches(c, "problem")).length,
  };
}

/** The containers that match the search (name, image or id) and filter, by name. */
export function filterContainers(list: Container[], query: string, f: ContainerFilter): Container[] {
  const q = query.trim().toLowerCase();
  return list
    .filter((c) => matches(c, f))
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q) || c.id.startsWith(q))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function shortId(id: string): string {
  return id.slice(0, 12);
}

export interface ContainerActionButton {
  action: ContainerAction;
  label: string;
  available: boolean;
  danger: boolean;
}

/** The changes, with the ones that make no sense for its state turned off. */
export function containerActions(c: Pick<Container, "state">): ContainerActionButton[] {
  const running = c.state === "running" || c.state === "restarting";
  const stopped = c.state === "exited" || c.state === "created" || c.state === "dead";
  return [
    { action: "start", label: "Start", available: stopped, danger: false },
    { action: "stop", label: "Stop", available: running, danger: true },
    { action: "restart", label: "Restart", available: running, danger: true },
  ];
}

/** The question asked before a change. `project` is its Compose project. */
export function containerConfirm(action: ContainerAction, c: Pick<Container, "name">, host: string, project: string | null): { title: string; what: string; button: string; warning: string | null } {
  const verb = { start: "Start", stop: "Stop", restart: "Restart" }[action];
  const what = {
    start: `Start the container ${c.name} on ${host}.`,
    stop: `Stop the container ${c.name} on ${host}. What it serves is unavailable until it is started again.`,
    restart: `Restart the container ${c.name} on ${host}. What it serves is unavailable for a moment.`,
  }[action];
  const warning =
    project && action !== "start"
      ? `${c.name} is part of the Compose project "${project}". Other containers in it may depend on it, and docker compose up will bring it back.`
      : null;
  return { title: `${verb} ${c.name}?`, what, button: verb, warning };
}

/** The facts shown for a container, leaving out the ones with nothing to say. */
export function containerFacts(d: ContainerDetails, status: string, ports: string): [string, string][] {
  const rows: [string, string | null][] = [
    ["Image", d.image],
    ["Id", shortId(d.id)],
    ["Status", status || null],
    ["Ports", ports || null],
    ["Started", d.started],
    ["Finished", d.state === "running" ? null : d.finished],
    ["Exit code", d.state === "running" || d.exitCode === null ? null : `${d.exitCode}${d.oomKilled ? " (ran out of memory)" : ""}`],
    ["Restarts", d.restarts === null ? null : String(d.restarts)],
    ["Restart policy", d.restartPolicy && d.restartPolicy !== "no" ? d.restartPolicy : null],
    ["Compose", d.project ? (d.service ? `${d.project} / ${d.service}` : d.project) : null],
    ["Networks", d.networks.length ? d.networks.join(", ") : null],
    ["Mounts", d.mounts.length ? d.mounts.join("\n") : null],
  ];
  return rows.filter((r): r is [string, string] => !!r[1]);
}

/** Containers of one Compose project, or (project null) the ones in none. */
export interface ContainerGroup {
  project: string | null;
  containers: Container[];
  running: number;
  stopped: number;
}

/** Groups containers by Compose project: projects by name, then the rest. */
export function groupContainers(list: Container[]): ContainerGroup[] {
  const by = new Map<string | null, Container[]>();
  for (const c of list) {
    const k = c.project || null;
    by.set(k, [...(by.get(k) ?? []), c]);
  }
  const keys = [...by.keys()].filter((k): k is string => k !== null).sort((a, b) => a.localeCompare(b));
  const order: (string | null)[] = by.has(null) ? [...keys, null] : keys;
  return order.map((project) => {
    const containers = [...(by.get(project) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    const running = containers.filter((c) => c.state === "running").length;
    return { project, containers, running, stopped: containers.length - running };
  });
}

/** The stats row for a container: `stats` prints the short id, so match by prefix. */
export function statFor(id: string, stats: ContainerStat[]): ContainerStat | null {
  const full = id.toLowerCase();
  return stats.find((s) => s.id.length >= 12 && full.startsWith(s.id.toLowerCase())) ?? null;
}

/** "512 B", "12.5 MiB", "120 MiB", "1.9 GiB". */
export function formatBytes(n: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let v = Math.max(0, n);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  if (i === 0) return `${Math.round(v)} B`;
  const shown = v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10);
  return `${shown} ${units[i]}`;
}

/** The short line on a list row: "3% · 120 MiB". */
export function statText(s: ContainerStat): string {
  return `${Math.round(s.cpu)}% · ${formatBytes(s.memUsed)}`;
}

/** Memory for the facts: "120 MiB of 1.9 GiB (6%)". */
export function memoryText(s: ContainerStat): string {
  return `${formatBytes(s.memUsed)} of ${formatBytes(s.memLimit)} (${Math.round(s.memPercent)}%)`;
}

/** The question asked before opening a shell inside a container. */
export function shellConfirm(c: Pick<Container, "name">, host: string): { title: string; what: string; button: string; warning: string } {
  return {
    title: `Open a shell in ${c.name}?`,
    what: `Open a terminal inside the container ${c.name} on ${host}.`,
    button: "Open shell",
    warning: "You will be inside the container as its default user, often root. Anything you type runs there and can change or break what it serves.",
  };
}
