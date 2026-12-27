// Kubernetes logic that needs no DOM: a pod's and a workload's state in
// words, which pods belong to what, filtering, ages and the facts shown.
// server-kubernetes.ts draws it.

import type { KubeChange, KubeContext, KubeEvent, KubeList, KubeTarget, Pod, PodContainer, TunnelEntry, Workload, WorkloadKind } from "./ipc";
import type { StateKind } from "./server-model";

export type KubeFilter = "all" | "healthy" | "problem";

export interface KubeState {
  kind: StateKind;
  label: string;
}

/** What a list says in place of rows. */
export interface KubeStatus {
  text: string;
  problem: boolean;
}

/** What to say instead of rows: what is going on, else what went wrong, else that no answer came yet. Null when `list` can be shown, so "nothing here" always follows an answer. */
export function listStatus(now: KubeStatus | null, problem: string | undefined, list: KubeList<unknown> | null): KubeStatus | null {
  if (now) return now;
  if (problem) return { text: problem, problem: true };
  return list ? null : { text: "Reading…", problem: false };
}

const STARTING = new Set(["Pending", "ContainerCreating", "PodInitializing", "Terminating"]);
/** How long a pod may take to start before it counts as a problem. */
const START_MS = 2 * 60_000;

/** A pod's colour and label. The words are the ones `kubectl get pods` uses. */
export function podState(p: Pick<Pod, "status" | "ready" | "total">): KubeState {
  if (p.status === "Running") return p.ready >= p.total ? { kind: "running", label: "Running" } : { kind: "busy", label: `Running, ${p.ready}/${p.total} ready` };
  if (p.status === "Completed" || p.status === "Succeeded") return { kind: "stopped", label: "Completed" };
  if (STARTING.has(p.status) || /^Init:\d+\/\d+$/.test(p.status)) return { kind: "busy", label: p.status };
  return { kind: "failed", label: p.status };
}

/** The jobs a cron job made, newest first. */
function jobsOf(cron: Workload, all: Workload[]): Workload[] {
  return all
    .filter((j) => j.kind === "Job" && j.ownerKind === "CronJob" && j.ownerName === cron.name && j.namespace === cron.namespace)
    .sort((a, b) => (b.created ?? "").localeCompare(a.created ?? ""));
}

/** A workload's colour and label. `all` lets a cron job say how its last job went. */
export function workloadState(w: Workload, all: Workload[] = []): KubeState {
  if (w.kind === "Job") {
    if (w.done === "Complete") return { kind: "stopped", label: "Completed" };
    if (w.done === "Failed") return { kind: "failed", label: "Failed" };
    if (w.suspended) return { kind: "stopped", label: "Suspended" };
    return { kind: "busy", label: w.active ? "Running" : "Waiting" };
  }
  if (w.kind === "CronJob") {
    if (w.active) return { kind: "busy", label: "Running" };
    if (jobsOf(w, all)[0]?.done === "Failed") return { kind: "failed", label: "Last run failed" };
    return w.suspended ? { kind: "stopped", label: "Suspended" } : { kind: "other", label: "Scheduled" };
  }
  if (!w.wanted) return { kind: "stopped", label: w.kind === "DaemonSet" ? "No matching nodes" : "Scaled to 0" };
  const label = `${w.ready}/${w.wanted} ready`;
  if (w.ready >= w.wanted) return { kind: "running", label };
  return { kind: w.ready ? "busy" : "failed", label };
}

/** Whether something wants a look: it failed, is not ready, or has been starting for too long. */
function podTrouble(p: Pod): boolean {
  const s = podState(p);
  if (s.kind !== "busy") return s.kind === "failed";
  if (p.status === "Running") return true;
  return p.status !== "Terminating" && !(Date.now() - Date.parse(p.created ?? "") < START_MS);
}

function workloadTrouble(w: Workload, all: Workload[]): boolean {
  const s = workloadState(w, all);
  return s.kind === "failed" || (s.kind === "busy" && w.kind !== "Job" && w.kind !== "CronJob");
}

function countBy<T>(list: T[], trouble: (x: T) => boolean): Record<KubeFilter, number> {
  const problem = list.filter(trouble).length;
  return { all: list.length, healthy: list.length - problem, problem };
}

const wanted = (f: KubeFilter, trouble: boolean) => f === "all" || (f === "problem") === trouble;

export const podCounts = (list: Pod[]) => countBy(list, podTrouble);
export const workloadCounts = (list: Workload[], all: Workload[] = list) => countBy(list, (w) => workloadTrouble(w, all));

/** The pods that match the search (name, node, status or image) and filter, by name. */
export function filterPods(list: Pod[], query: string, f: KubeFilter): Pod[] {
  const q = query.trim().toLowerCase();
  return list
    .filter((p) => wanted(f, podTrouble(p)))
    .filter((p) => !q || [p.name, p.node ?? "", p.status, ...p.containers.map((c) => c.image)].some((s) => s.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace));
}

/** The workloads that match the search (name, kind or image) and filter, by name. */
export function filterWorkloads(list: Workload[], query: string, f: KubeFilter, all: Workload[] = list): Workload[] {
  const q = query.trim().toLowerCase();
  return list
    .filter((w) => wanted(f, workloadTrouble(w, all)))
    .filter((w) => !q || [w.name, w.kind, ...w.images].some((s) => s.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace));
}

const KINDS: WorkloadKind[] = ["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"];

/** The workloads to list: a job made by a listed cron job is left to it. */
export function listedWorkloads(list: Workload[]): Workload[] {
  const crons = new Set(list.filter((w) => w.kind === "CronJob").map((w) => `${w.namespace}/${w.name}`));
  return list.filter((w) => !(w.kind === "Job" && w.ownerKind === "CronJob" && crons.has(`${w.namespace}/${w.ownerName}`)));
}

/** Workloads by kind, in a fixed order, each kind by name. */
export function groupWorkloads(list: Workload[]): { kind: WorkloadKind; items: Workload[] }[] {
  const shown = listedWorkloads(list).sort((a, b) => a.name.localeCompare(b.name));
  return KINDS.map((kind) => ({ kind, items: shown.filter((w) => w.kind === kind) })).filter((g) => g.items.length);
}

/** The pods a workload made; a cron job's through its jobs. */
export function podsOf(w: Workload, pods: Pod[], all: Workload[]): Pod[] {
  const makers = w.kind === "CronJob" ? jobsOf(w, all) : [w];
  return pods.filter((p) => makers.some((m) => p.namespace === m.namespace && p.ownerKind === m.kind && p.ownerName === m.name));
}

/** "42s", "15m", "3h", "4d"; empty when there is no time. */
export function ageText(time: string | null, now = Date.now()): string {
  const at = time ? Date.parse(time) : NaN;
  if (Number.isNaN(at)) return "";
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 120) return `${s}s`;
  if (s < 2 * 3600) return `${Math.floor(s / 60)}m`;
  if (s < 2 * 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** A container's state in words. */
export function containerText(c: PodContainer, now = Date.now()): string {
  const age = ageText(c.since, now);
  if (c.state === "running") return age ? `Running for ${age}` : "Running";
  if (c.state === "waiting") return c.reason ? `Waiting: ${c.reason}` : "Waiting";
  if (c.state === "terminated") return `Ended${age ? ` ${age} ago` : ""}${c.exitCode === null ? "" : ` with exit code ${c.exitCode}`}${c.reason ? ` (${c.reason})` : ""}`;
  return "No state yet";
}

/** The container whose logs to open: one in trouble, else the first main one. */
export function defaultContainer(p: Pick<Pod, "containers">): string | null {
  const ended = (c: PodContainer) => c.state === "terminated" && c.exitCode === 0;
  const stuck = (c: PodContainer) =>
    !ended(c) && (c.state === "terminated" || (c.state === "waiting" && c.reason !== "PodInitializing" && c.reason !== "ContainerCreating"));
  const main = p.containers.filter((c) => c.kind === "main");
  return (p.containers.find(stuck) ?? main[0] ?? p.containers[0])?.name ?? null;
}

/** The namespace to open first; null means all of them. */
export function startNamespace(ctx: KubeContext, mayList: boolean): string | null {
  return ctx.namespace ?? (mayList ? null : "default");
}

const filled = (rows: [string, string | null][]) => rows.filter((r): r is [string, string] => !!r[1]);

export function podFacts(p: Pod, now = Date.now()): [string, string][] {
  return filled([
    ["Namespace", p.namespace],
    ["Ready", `${p.ready} of ${p.total}`],
    ["Restarts", String(p.restarts)],
    ["Made by", p.ownerKind && p.ownerName ? `${p.ownerKind} ${p.ownerName}` : null],
    ["Node", p.node],
    ["Address", p.ip],
    ["Age", ageText(p.created, now)],
  ]);
}

export function workloadFacts(w: Workload, now = Date.now()): [string, string][] {
  const runs = w.kind === "CronJob";
  const job = w.kind === "Job";
  const last = ageText(w.lastRun, now);
  return filled([
    ["Kind", w.kind],
    ["Namespace", w.namespace],
    [job ? "Completed" : "Ready", runs ? null : `${w.ready} of ${w.wanted}`],
    ["On the newest version", !runs && !job && w.updated < w.wanted ? `${w.updated} of ${w.wanted}` : null],
    ["Failed pods", w.failed ? String(w.failed) : null],
    ["Schedule", w.schedule],
    ["Last run", last ? `${last} ago` : null],
    ["Images", w.images.join("\n")],
    ["Age", ageText(w.created, now)],
  ]);
}

/** Warnings first, then the newest. */
export function sortEvents(list: KubeEvent[]): KubeEvent[] {
  return [...list].sort((a, b) => Number(b.warning) - Number(a.warning) || (b.last ?? "").localeCompare(a.last ?? ""));
}

/** What can be done to a workload. */
export function workloadActions(w: Workload): { restart: boolean; scale: boolean; forward: boolean } {
  const scaled = w.kind === "Deployment" || w.kind === "StatefulSet";
  return { restart: (scaled || w.kind === "DaemonSet") && w.wanted > 0, scale: scaled, forward: scaled && w.wanted > 0 };
}

export interface ChangeQuestion {
  title: string;
  what: string;
  button: string;
  warning: string | null;
  danger: boolean;
}

/** The words of the question before a change: what happens, and where. */
export function changeConfirm(c: KubeChange, o: Workload | Pod, at: { context: string }): ChangeQuestion {
  const where = `in ${o.namespace} on the cluster ${at.context}`;
  if (c.action === "delete") {
    const by = "ownerKind" in o && o.ownerKind && o.ownerName ? `${o.ownerKind} ${o.ownerName}` : null;
    return {
      title: `Delete the pod ${o.name}?`,
      what: `Stop and delete the pod ${o.name} ${where}. ${by ? (by.startsWith("Job ") ? `Its ${by} may start another.` : `Its ${by} makes a new one.`) : ""}`.trim(),
      button: "Delete pod",
      warning: by ? null : "Nothing makes this pod again: once deleted it is gone for good, with anything it kept inside.",
      danger: true,
    };
  }
  const w = o as Workload;
  const name = `${w.kind} ${w.name}`;
  if (c.action === "restart")
    return {
      title: `Restart ${w.name}?`,
      what: `Replace the pods of the ${name} ${where} with fresh ones, a few at a time.`,
      button: "Restart",
      warning: w.kind !== "Deployment" && w.wanted === 1 ? "It has one pod, so it is unavailable until the new one is ready." : null,
      danger: true,
    };
  return {
    title: `Scale ${w.name} to ${c.to}?`,
    what: `Change the ${name} ${where} from ${c.from} to ${c.to} pod${c.to === 1 ? "" : "s"}. If an autoscaler looks after it, it may set its own number again.`,
    button: `Scale to ${c.to}`,
    warning: c.to === 0 ? `With no pods it stops completely, until it is scaled up again.` : null,
    danger: c.to < c.from,
  };
}

/** The most pods Setu scales to (setu_server::kubernetes::MAX_REPLICAS checks it again). */
export const MAX_REPLICAS = 1000;

/** The number of pods typed in the scale dialog, or what is wrong with it. */
export function readReplicas(text: string, now: number): { to: number } | { error: string } {
  const t = text.trim();
  if (!/^\d{1,4}$/.test(t) || Number(t) > MAX_REPLICAS) return { error: `Type a whole number from 0 to ${MAX_REPLICAS}.` };
  const to = Number(t);
  return to === now ? { error: `It is already set to ${now}.` } : { to };
}

/** The ports the running containers of these pods say they listen on. */
export function forwardPorts(pods: Pod[]): number[] {
  return [...new Set(pods.flatMap((p) => p.containers.filter((c) => c.kind !== "init").flatMap((c) => c.ports)))];
}

const sameTarget = (a: KubeTarget | null | undefined, b: KubeTarget) =>
  !!a && a.tool === b.tool && a.context === b.context && a.namespace === b.namespace && a.kind === b.kind && a.name === b.name && !!a.sudo === !!b.sudo;

/** What the forward dialog starts from for a pod's port: the tunnel already saved for it, else a free port and a name. */
export function forwardStart(tunnels: TunnelEntry[], host: string, target: KubeTarget, port: number): { saved?: TunnelEntry; port: number; name: string } {
  const saved = tunnels.find((t) => t.host === host && t.targetPort === port && sameTarget(t.kube, target));
  // A remote tunnel's port is on its server.
  const used = tunnels.filter((t) => t.kind !== "remote" && t !== saved).map((t) => t.bindPort);
  return { saved, port: saved?.bindPort ?? freeLocalPort(port, used), name: saved?.name ?? `${target.name} (${target.namespace})`.slice(0, 80) };
}

/** A port on this computer for a pod's port: the same, or from 8000 up for low ones (80 → 8080 → 8081), skipping the ones other tunnels use. */
export function freeLocalPort(port: number, used: number[]): number {
  let p = port === 80 ? 8080 : port < 1024 ? 8000 + port : port;
  while (used.includes(p)) p = p >= 65535 ? 1024 : p + 1;
  return p;
}
