import { describe, expect, it } from "vitest";
import type { KubeEvent, KubeTarget, Pod, PodContainer, TunnelEntry, Workload } from "../src/ipc";
import { ageText, changeConfirm, containerText, defaultContainer, filterPods, filterWorkloads, forwardPorts, forwardStart, freeLocalPort, groupWorkloads, listStatus, podCounts, podFacts, podState, podsOf, readReplicas, sortEvents, startNamespace, workloadActions, workloadCounts, workloadFacts, workloadState } from "../src/kubernetes-model";

const T0 = "2026-12-23T10:00:00Z";
const NOW = Date.parse("2026-12-23T13:05:00Z");

const ct = (over: Partial<PodContainer> = {}): PodContainer => ({ name: "web", image: "nginx:1.27", kind: "main", ready: true, restarts: 0, state: "running", since: T0, exitCode: null, reason: null, ports: [], ...over });
const pod = (over: Partial<Pod> = {}): Pod => ({
  namespace: "shop",
  name: "web-5d9-x1",
  status: "Running",
  ready: 1,
  total: 1,
  restarts: 0,
  node: "node1",
  ip: "10.0.0.7",
  created: T0,
  ownerKind: "Deployment",
  ownerName: "web",
  containers: [ct()],
  ...over,
});
const wl = (over: Partial<Workload> = {}): Workload => ({
  kind: "Deployment",
  namespace: "shop",
  name: "web",
  created: T0,
  wanted: 3,
  ready: 3,
  updated: 3,
  failed: 0,
  active: 0,
  done: null,
  schedule: null,
  suspended: false,
  lastRun: null,
  ownerKind: null,
  ownerName: null,
  images: ["nginx:1.27"],
  ...over,
});

describe("pod states", () => {
  it("colours the words kubectl uses", () => {
    expect(podState(pod())).toEqual({ kind: "running", label: "Running" });
    expect(podState(pod({ ready: 1, total: 2 }))).toEqual({ kind: "busy", label: "Running, 1/2 ready" });
    expect(podState(pod({ status: "Completed", ready: 0 }))).toEqual({ kind: "stopped", label: "Completed" });
    for (const s of ["Pending", "ContainerCreating", "PodInitializing", "Init:0/1", "Terminating"]) expect(podState(pod({ status: s })).kind).toBe("busy");
    for (const s of ["CrashLoopBackOff", "Error", "ImagePullBackOff", "OOMKilled", "Evicted", "ExitCode:3", "Init:CrashLoopBackOff", "Init:Error", "Unknown"])
      expect(podState(pod({ status: s })).kind).toBe("failed");
  });

  it("counts and filters, problems first when asked", () => {
    const list = [pod({ name: "b" }), pod({ name: "a", status: "CrashLoopBackOff", ready: 0 }), pod({ name: "c", status: "Completed", ready: 0, node: "node2" })];
    expect(podCounts(list)).toEqual({ all: 3, healthy: 2, problem: 1 });
    expect(filterPods(list, "", "all").map((p) => p.name)).toEqual(["a", "b", "c"]);
    expect(filterPods(list, "", "problem").map((p) => p.name)).toEqual(["a"]);
    expect(filterPods(list, "NODE2", "all").map((p) => p.name)).toEqual(["c"]);
    expect(filterPods(list, "nginx", "all")).toHaveLength(3);
  });
});

describe("pods that are stuck starting", () => {
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  it("are problems once they have had two minutes", () => {
    for (const status of ["Pending", "ContainerCreating", "PodInitializing", "Init:0/1"]) {
      expect(podCounts([pod({ status, ready: 0, created: at(10) })]).problem).toBe(1);
      expect(podCounts([pod({ status, ready: 0, created: at(1) })]).problem).toBe(0);
    }
    expect(podCounts([pod({ status: "Terminating", ready: 0, created: at(10) })]).problem).toBe(0);
  });
});

describe("what a list says when it shows no rows", () => {
  const empty = { items: [], truncated: false, note: null };
  it("never says there is nothing before an answer", () => {
    expect(listStatus(null, undefined, null)).toEqual({ text: "Reading…", problem: false });
  });
  it("puts what is going on before an old problem, and a problem before the rows", () => {
    const now = { text: "Opening prod…", problem: false };
    expect(listStatus(now, "refused", empty)).toEqual(now);
    expect(listStatus(null, "refused", empty)).toEqual({ text: "refused", problem: true });
    expect(listStatus(null, undefined, empty)).toBeNull();
  });
});

describe("workload states", () => {
  it("says how many are ready", () => {
    expect(workloadState(wl())).toEqual({ kind: "running", label: "3/3 ready" });
    expect(workloadState(wl({ ready: 2 }))).toEqual({ kind: "busy", label: "2/3 ready" });
    expect(workloadState(wl({ ready: 0 }))).toEqual({ kind: "failed", label: "0/3 ready" });
    expect(workloadState(wl({ wanted: 0, ready: 0 }))).toEqual({ kind: "stopped", label: "Scaled to 0" });
    expect(workloadState(wl({ kind: "DaemonSet", wanted: 0, ready: 0 }))).toEqual({ kind: "stopped", label: "No matching nodes" });
  });

  it("reads jobs and cron jobs", () => {
    const job = (o: Partial<Workload>) => wl({ kind: "Job", name: "report-1", wanted: 1, ready: 0, ownerKind: "CronJob", ownerName: "report", ...o });
    const cron = (o: Partial<Workload> = {}) => wl({ kind: "CronJob", name: "report", wanted: 0, ready: 0, schedule: "* * * * *", ...o });
    expect(workloadState(job({ done: "Complete", ready: 1 }))).toEqual({ kind: "stopped", label: "Completed" });
    expect(workloadState(job({ done: "Failed" }))).toEqual({ kind: "failed", label: "Failed" });
    expect(workloadState(job({ active: 1 }))).toEqual({ kind: "busy", label: "Running" });
    expect(workloadState(job({ suspended: true }))).toEqual({ kind: "stopped", label: "Suspended" });
    expect(workloadState(cron())).toEqual({ kind: "other", label: "Scheduled" });
    expect(workloadState(cron({ active: 1 }))).toEqual({ kind: "busy", label: "Running" });
    expect(workloadState(cron({ suspended: true }))).toEqual({ kind: "stopped", label: "Suspended" });
    // The newest job decides whether the last run failed.
    const old = job({ name: "report-1", done: "Failed", created: "2026-12-23T10:00:00Z" });
    const fresh = job({ name: "report-2", done: "Complete", created: "2026-12-23T10:05:00Z" });
    expect(workloadState(cron(), [old, fresh]).label).toBe("Scheduled");
    expect(workloadState(cron(), [fresh, { ...old, created: "2026-12-23T10:09:00Z" }])).toEqual({ kind: "failed", label: "Last run failed" });
    expect(workloadState(cron(), [{ ...old, namespace: "other" }]).label).toBe("Scheduled");
  });

  it("groups by kind and leaves a cron job's jobs to the cron job", () => {
    const list = [wl({ kind: "CronJob", name: "report" }), wl({ kind: "Job", name: "report-1", ownerKind: "CronJob", ownerName: "report" }), wl({ kind: "Job", name: "once" }), wl({ name: "b" }), wl({ name: "a" })];
    expect(groupWorkloads(list).map((g) => [g.kind, g.items.map((w) => w.name)])).toEqual([
      ["Deployment", ["a", "b"]],
      ["Job", ["once"]],
      ["CronJob", ["report"]],
    ]);
    // A job whose cron job is not in the list is shown itself.
    expect(groupWorkloads([list[1]]).map((g) => g.items.length)).toEqual([1]);
  });

  it("counts and filters", () => {
    const list = [wl(), wl({ name: "api", ready: 0 }), wl({ name: "slow", ready: 1 })];
    expect(workloadCounts(list)).toEqual({ all: 3, healthy: 1, problem: 2 });
    expect(filterWorkloads(list, "", "problem").map((w) => w.name)).toEqual(["api", "slow"]);
    expect(filterWorkloads(list, "AP", "all").map((w) => w.name)).toEqual(["api"]);
  });
});

describe("pods of a workload", () => {
  it("matches the owner, in the same namespace", () => {
    const pods = [pod(), pod({ name: "x", ownerName: "api" }), pod({ name: "y", namespace: "other" }), pod({ name: "z", ownerKind: "StatefulSet" })];
    expect(podsOf(wl(), pods, []).map((p) => p.name)).toEqual(["web-5d9-x1"]);
  });
  it("follows a cron job through its jobs", () => {
    const cron = wl({ kind: "CronJob", name: "report" });
    const job = wl({ kind: "Job", name: "report-1", ownerKind: "CronJob", ownerName: "report" });
    const pods = [pod({ name: "p", ownerKind: "Job", ownerName: "report-1" }), pod({ name: "q", ownerKind: "Job", ownerName: "once" })];
    expect(podsOf(cron, pods, [cron, job]).map((p) => p.name)).toEqual(["p"]);
  });
});

describe("words", () => {
  it("writes ages like kubectl", () => {
    expect(ageText(T0, NOW)).toBe("3h");
    expect(ageText("2026-12-23T13:04:18Z", NOW)).toBe("42s");
    expect(ageText("2026-12-23T12:50:00Z", NOW)).toBe("15m");
    expect(ageText("2026-12-19T12:50:00Z", NOW)).toBe("4d");
    // A server whose clock is ahead, and nothing at all.
    expect(ageText("2026-12-23T13:06:00Z", NOW)).toBe("0s");
    expect(ageText(null, NOW)).toBe("");
    expect(ageText("nonsense", NOW)).toBe("");
  });

  it("puts a container's state in words", () => {
    expect(containerText(ct(), NOW)).toBe("Running for 3h");
    expect(containerText(ct({ state: "waiting", since: null, reason: "CrashLoopBackOff" }), NOW)).toBe("Waiting: CrashLoopBackOff");
    expect(containerText(ct({ state: "terminated", exitCode: 1, reason: "Error" }), NOW)).toBe("Ended 3h ago with exit code 1 (Error)");
    expect(containerText(ct({ state: "", since: null }), NOW)).toBe("No state yet");
  });

  it("opens the logs of the container in trouble, else the first main one", () => {
    const init = ct({ name: "init", kind: "init", state: "terminated", exitCode: 0, ready: true });
    const bad = ct({ name: "side", ready: false, state: "waiting", reason: "CrashLoopBackOff" });
    expect(defaultContainer(pod({ containers: [init, ct(), bad] }))).toBe("side");
    expect(defaultContainer(pod({ containers: [init, ct()] }))).toBe("web");
    // An init container that failed is why the rest have not started.
    const waiting = ct({ ready: false, state: "waiting", reason: "PodInitializing", since: null });
    expect(defaultContainer(pod({ containers: [{ ...init, state: "terminated", exitCode: 1, ready: false }, waiting] }))).toBe("init");
    expect(defaultContainer(pod({ containers: [] }))).toBeNull();
  });

  it("chooses where to start", () => {
    const ctx = (namespace: string | null) => ({ name: "c", cluster: "c", namespace });
    expect(startNamespace(ctx("shop"), true)).toBe("shop");
    expect(startNamespace(ctx(null), true)).toBeNull();
    expect(startNamespace(ctx(null), false)).toBe("default");
  });

  it("lists facts without empty ones", () => {
    const keys = (rows: [string, string][]) => rows.map(([k]) => k);
    expect(podFacts(pod(), NOW)).toContainEqual(["Made by", "Deployment web"]);
    expect(keys(podFacts(pod({ node: null, ip: null, ownerKind: null, ownerName: null }), NOW))).toEqual(["Namespace", "Ready", "Restarts", "Age"]);
    expect(workloadFacts(wl({ updated: 1 }), NOW)).toContainEqual(["On the newest version", "1 of 3"]);
    expect(keys(workloadFacts(wl({ kind: "CronJob", schedule: "* * * * *", lastRun: T0 }), NOW))).toEqual(["Kind", "Namespace", "Schedule", "Last run", "Images", "Age"]);
  });

  it("puts warnings first, then the newest", () => {
    const e = (reason: string, warning: boolean, last: string | null): KubeEvent => ({ namespace: "shop", warning, object: "Pod/x", count: 1, last, reason, message: "" });
    const list = [e("old", false, T0), e("new", false, "2026-12-23T12:00:00Z"), e("warn", true, T0), e("none", true, null)];
    expect(sortEvents(list).map((x) => x.reason)).toEqual(["warn", "none", "new", "old"]);
  });
});

describe("changes", () => {
  const at = { host: "bastion", context: "prod" };

  it("offers what fits the kind", () => {
    expect(workloadActions(wl())).toEqual({ restart: true, scale: true, forward: true });
    expect(workloadActions(wl({ kind: "StatefulSet" }))).toEqual({ restart: true, scale: true, forward: true });
    expect(workloadActions(wl({ kind: "DaemonSet" }))).toEqual({ restart: true, scale: false, forward: false });
    expect(workloadActions(wl({ kind: "Job" }))).toEqual({ restart: false, scale: false, forward: false });
    // Nothing to restart or reach at 0, but it can be scaled up.
    expect(workloadActions(wl({ wanted: 0 }))).toEqual({ restart: false, scale: true, forward: false });
  });

  it("says where a change happens", () => {
    for (const c of [{ action: "restart" }, { action: "scale", from: 3, to: 5 }] as const) {
      const q = changeConfirm(c, wl(), at);
      expect(q.what).toContain("shop");
      expect(q.what).toContain("prod");
    }
    expect(changeConfirm({ action: "scale", from: 3, to: 5 }, wl(), at)).toMatchObject({ title: "Scale web to 5?", button: "Scale to 5", danger: false });
  });

  it("warns before an outage", () => {
    const zero = changeConfirm({ action: "scale", from: 3, to: 0 }, wl(), at);
    expect(zero.danger).toBe(true);
    expect(zero.warning).toContain("stops completely");
    expect(changeConfirm({ action: "restart" }, wl({ kind: "StatefulSet", wanted: 1 }), at).warning).toContain("unavailable");
    expect(changeConfirm({ action: "restart" }, wl(), at).warning).toBeNull();
  });

  it("says whether a deleted pod comes back", () => {
    const back = changeConfirm({ action: "delete" }, pod(), at);
    expect(back.what).toContain("Deployment web makes a new one");
    expect(back.warning).toBeNull();
    expect(back.danger).toBe(true);
    const gone = changeConfirm({ action: "delete" }, pod({ ownerKind: null, ownerName: null }), at);
    expect(gone.warning).toContain("gone for good");
  });

  it("reads a number of pods strictly", () => {
    expect(readReplicas(" 5 ", 3)).toEqual({ to: 5 });
    expect(readReplicas("0", 3)).toEqual({ to: 0 });
    for (const bad of ["", "-1", "1.5", "1e3", "abc", "1001", "3"]) expect(readReplicas(bad, 3)).toHaveProperty("error");
  });

  it("suggests ports to forward", () => {
    const two = [pod({ containers: [ct({ ports: [8443, 80] }), ct({ kind: "init", ports: [1] })] }), pod({ name: "b", containers: [ct({ ports: [80] })] })];
    expect(forwardPorts(two)).toEqual([8443, 80]);
    expect(forwardPorts([])).toEqual([]);
    expect(freeLocalPort(6379, [])).toBe(6379);
    // Low ports need administrator rights, so 80 becomes 8080.
    expect(freeLocalPort(80, [])).toBe(8080);
    expect(freeLocalPort(80, [8080, 8081])).toBe(8082);
    expect(freeLocalPort(65535, [65535])).toBe(1024);
  });

  it("starts a forward from the tunnel saved for that port", () => {
    const web: KubeTarget = { tool: "kubectl", context: "prod", namespace: "shop", kind: "Deployment", name: "web", sudo: false };
    const entry = (id: string, bindPort: number, targetPort: number, over: Partial<TunnelEntry> = {}) =>
      ({ id, name: id, host: "bastion", kind: "kubernetes", bindAddress: "127.0.0.1", bindPort, targetPort, kube: web, ...over }) as TunnelEntry;
    const saved = [entry("mine", 9000, 80), entry("db", 5432, 5432, { kind: "local", kube: null }), entry("far", 8443, 1, { kind: "remote", kube: null })];
    const at80 = forwardStart(saved, "bastion", web, 80);
    expect([at80.saved?.id, at80.port, at80.name]).toEqual(["mine", 9000, "mine"]);
    // Rust leaves `sudo` out when it is off.
    const { sudo: _, ...bare } = web;
    expect(forwardStart([entry("mine", 9000, 80, { kube: bare })], "bastion", web, 80).saved?.id).toBe("mine");
    // Another port of the same workload is a tunnel of its own, beside the first.
    expect(forwardStart([entry("mine", 8080, 80)], "bastion", web, 8080)).toEqual({ saved: undefined, port: 8081, name: "web (shop)" });
    expect(forwardStart(saved, "bastion", web, 5432).port).toBe(5433);
    // A remote tunnel listens on the server.
    expect(forwardStart(saved, "bastion", web, 8443).port).toBe(8443);
    // The same name through another host, cluster or login is not the same.
    expect(forwardStart(saved, "other", web, 80).saved).toBeUndefined();
    expect(forwardStart(saved, "bastion", { ...web, sudo: true }, 80).saved).toBeUndefined();
    expect(forwardStart(saved, "bastion", { ...web, context: "test" }, 80).saved).toBeUndefined();
  });
});
