import { describe, expect, it } from "vitest";
import { danglingSummary, filterImages, imageActions, imageConfirm, imageCounts, imageFacts, imageName } from "../src/images-model";
import type { Image } from "../src/ipc";

const A = "3f4a9c1e2b7d8a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f";
const i = (over: Partial<Image>): Image => ({ id: A, repository: "nginx", tag: "alpine", size: "52.4MB", created: "2026-11-01 10:00:00 +0000 UTC", usedBy: [], dangling: false, ...over });

describe("images model", () => {
  it("names images, untagged ones by short id", () => {
    expect(imageName(i({}))).toBe("nginx:alpine");
    expect(imageName(i({ tag: null }))).toBe("nginx");
    expect(imageName(i({ repository: null, tag: null }))).toBe("<untagged> 3f4a9c1e2b7d");
  });

  it("counts and filters by use", () => {
    const list = [i({ usedBy: ["web"] }), i({ id: "b".repeat(64), repository: "busybox", tag: "latest" }), i({ id: "c".repeat(64), repository: null, tag: null, dangling: true })];
    expect(imageCounts(list)).toEqual({ all: 3, used: 1, unused: 2, dangling: 1 });
    expect(filterImages(list, "", "unused").map(imageName)).toEqual(["<untagged> cccccccccccc", "busybox:latest"]);
    expect(filterImages(list, "nginx", "all").length).toBe(1);
    expect(filterImages(list, "bbbb", "all").length).toBe(1);
    expect(filterImages(list, "", "dangling").length).toBe(1);
  });

  it("offers removal only for images no container uses", () => {
    expect(imageActions(i({ usedBy: ["web", "api"] }))).toEqual({ remove: false, why: "Used by web, api. Remove those containers first." });
    expect(imageActions(i({}))).toEqual({ remove: true, why: null });
  });

  it("asks plainly before a clean-up", () => {
    const q = imageConfirm("remove", i({}), "prod-1");
    expect(q.title).toBe("Remove nginx:alpine?");
    expect(q.what).toContain("from prod-1");
    expect(q.warning).toContain("pulled or built again");
    const p = imageConfirm("prune-dangling", null, "prod-1", [i({ dangling: true, size: "4.3MB" }), i({ dangling: true, size: "1MB" })]);
    expect(p.title).toBe("Remove 2 dangling images?");
    expect(p.what).toContain("No container uses them");
  });

  it("summarises dangling images and lists the facts", () => {
    expect(danglingSummary([i({ dangling: true }), i({})])).toBe("1 dangling");
    expect(danglingSummary([i({})])).toBe("");
    expect(imageFacts(i({ usedBy: ["web"] }))).toEqual([
      ["Repository", "nginx"],
      ["Tag", "alpine"],
      ["Id", "3f4a9c1e2b7d"],
      ["Size", "52.4MB"],
      ["Created", "2026-11-01 10:00:00 +0000 UTC"],
      ["Used by", "web"],
    ]);
    expect(imageFacts(i({ repository: null, tag: null })).find((f) => f[0] === "Used by")).toEqual(["Used by", "No container"]);
  });
});
