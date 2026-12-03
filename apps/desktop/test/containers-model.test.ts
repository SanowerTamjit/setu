import { describe, expect, it } from "vitest";
import { containerActions, containerConfirm, shellConfirm, containerCounts, containerFacts, containerState, filterContainers, formatBytes, groupContainers, memoryText, shortId, statFor, statText } from "../src/containers-model";
import type { Container, ContainerDetails, ContainerStat } from "../src/ipc";

const c = (over: Partial<Container>): Container => ({
  id: "3f4a9c1e2b7d8a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f",
  name: "web",
  image: "nginx:1.27",
  state: "running",
  status: "Up 2 hours",
  health: null,
  ports: "",
  created: "",
  project: null,
  service: null,
  ...over,
});

describe("containers model", () => {
  it("puts states in words, with health first when it is bad", () => {
    expect(containerState(c({}))).toEqual({ kind: "running", label: "Running" });
    expect(containerState(c({ health: "healthy" }))).toEqual({ kind: "running", label: "Running, healthy" });
    expect(containerState(c({ health: "unhealthy" }))).toEqual({ kind: "failed", label: "Unhealthy" });
    expect(containerState(c({ health: "starting" }))).toEqual({ kind: "busy", label: "Starting" });
    expect(containerState(c({ state: "exited", status: "Exited (0) 1 hour ago" }))).toEqual({ kind: "stopped", label: "Stopped (exit 0)" });
    expect(containerState(c({ state: "exited", status: "Exited (137) 1 hour ago" }))).toEqual({ kind: "failed", label: "Stopped (exit 137)" });
    expect(containerState(c({ state: "restarting" }))).toEqual({ kind: "busy", label: "Restarting" });
    expect(containerState(c({ state: "paused" })).kind).toBe("other");
    expect(containerState(c({ state: "dead" })).kind).toBe("failed");
  });

  it("filters and counts", () => {
    const list = [c({ name: "web" }), c({ name: "db", image: "postgres:16", state: "exited", status: "Exited (1) now" }), c({ name: "api", health: "unhealthy" })];
    expect(containerCounts(list)).toEqual({ all: 3, running: 2, stopped: 1, problem: 2 });
    expect(filterContainers(list, "", "running").map((x) => x.name)).toEqual(["api", "web"]);
    expect(filterContainers(list, "", "problem").map((x) => x.name)).toEqual(["api", "db"]);
    expect(filterContainers(list, "postgres", "all").map((x) => x.name)).toEqual(["db"]);
    expect(filterContainers(list, "3f4a9c", "all")).toHaveLength(3);
  });

  it("offers only changes that make sense", () => {
    const on = (x: Container) => containerActions(x).filter((a) => a.available).map((a) => a.action);
    expect(on(c({}))).toEqual(["stop", "restart"]);
    expect(on(c({ state: "exited" }))).toEqual(["start"]);
    expect(on(c({ state: "paused" }))).toEqual([]);
  });

  it("asks plainly, and warns for Compose and for this computer's link", () => {
    const q = containerConfirm("stop", c({}), "prod-1", "shop");
    expect(q.title).toBe("Stop web?");
    expect(q.button).toBe("Stop");
    expect(q.warning).toContain("shop");
    expect(containerConfirm("start", c({ state: "exited" }), "prod-1", null).warning).toBeNull();
    expect(containerConfirm("restart", c({}), "prod-1", null).what).toContain("prod-1");
  });

  it("lists facts without empty ones", () => {
    const d: ContainerDetails = {
      id: c({}).id,
      name: "web",
      image: "nginx:1.27",
      state: "exited",
      started: "2026-12-03T08:00:00Z",
      finished: null,
      exitCode: 137,
      oomKilled: true,
      restarts: 4,
      restartPolicy: "unless-stopped",
      project: "shop",
      service: "web",
      networks: ["shop_default"],
      mounts: [],
    };
    const f = Object.fromEntries(containerFacts(d, "Up 2 hours", "0.0.0.0:8080->80/tcp"));
    expect(f["Id"]).toBe("3f4a9c1e2b7d");
    expect(f["Exit code"]).toBe("137 (ran out of memory)");
    expect(f["Compose"]).toBe("shop / web");
    expect(f["Ports"]).toBe("0.0.0.0:8080->80/tcp");
    expect(f["Mounts"]).toBeUndefined();
    expect(f["Finished"]).toBeUndefined();
    expect(shortId("abc")).toBe("abc");
  });

  it("groups containers by Compose project, projects first by name", () => {
    const groups = groupContainers([
      c({ name: "solo" }),
      c({ name: "shop-db", project: "shop", state: "exited" }),
      c({ name: "blog-web", project: "blog" }),
      c({ name: "shop-web", project: "shop" }),
    ]);
    expect(groups.map((g) => g.project)).toEqual(["blog", "shop", null]);
    expect(groups[1]).toMatchObject({ running: 1, stopped: 1 });
    expect(groups[1].containers.map((x) => x.name)).toEqual(["shop-db", "shop-web"]);
    expect(groups[2].containers.map((x) => x.name)).toEqual(["solo"]);
    expect(groupContainers([])).toEqual([]);
  });

  it("finds a container's stats by its short or full id", () => {
    const s: ContainerStat = { id: "3f4a9c1e2b7d", cpu: 3.24, memUsed: 125829120, memLimit: 2040109465, memPercent: 6.17 };
    expect(statFor(c({}).id, [s])).toBe(s);
    expect(statFor("aaaaaaaaaaaa", [s])).toBeNull();
    expect(statFor(c({}).id, [{ ...s, id: c({}).id }])?.cpu).toBe(3.24);
    expect(statText(s)).toBe("3% · 120 MiB");
    expect(statText({ ...s, cpu: 0.04 })).toBe("0% · 120 MiB");
    expect(memoryText(s)).toBe("120 MiB of 1.9 GiB (6%)");
  });

  it("writes byte counts in binary units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(13107200)).toBe("12.5 MiB");
    expect(formatBytes(125829120)).toBe("120 MiB");
    expect(formatBytes(2087354106)).toBe("1.9 GiB");
    expect(formatBytes(0)).toBe("0 B");
  });

  it("warns plainly before a shell inside a container", () => {
    const q = shellConfirm(c({ name: "web" }), "prod-1");
    expect(q.title).toBe("Open a shell in web?");
    expect(q.what).toBe("Open a terminal inside the container web on prod-1.");
    expect(q.button).toBe("Open shell");
    expect(q.warning).toContain("often root");
    expect(q.warning).toContain("runs there");
  });
});
