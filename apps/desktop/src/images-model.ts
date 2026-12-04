// Images logic that needs no DOM: names, filters, which clean-ups are
// offered and the question asked first. server-images.ts draws it.

import type { Image, ImageAction } from "./ipc";

export type ImageFilter = "all" | "used" | "unused" | "dangling";

/** "nginx:alpine", or "<untagged> 3f4a9c1e2b7d". */
export function imageName(i: Pick<Image, "id" | "repository" | "tag">): string {
  if (!i.repository) return `<untagged> ${i.id.slice(0, 12)}`;
  return i.tag ? `${i.repository}:${i.tag}` : i.repository;
}

function matches(i: Image, f: ImageFilter): boolean {
  if (f === "used") return i.usedBy.length > 0;
  if (f === "unused") return i.usedBy.length === 0;
  if (f === "dangling") return i.dangling;
  return true;
}

export function imageCounts(list: Image[]): Record<ImageFilter, number> {
  return {
    all: list.length,
    used: list.filter((i) => matches(i, "used")).length,
    unused: list.filter((i) => matches(i, "unused")).length,
    dangling: list.filter((i) => matches(i, "dangling")).length,
  };
}

/** Images matching the search (name or id) and filter, by name. */
export function filterImages(list: Image[], query: string, f: ImageFilter): Image[] {
  const q = query.trim().toLowerCase();
  return list
    .filter((i) => matches(i, f))
    .filter((i) => !q || imageName(i).toLowerCase().includes(q) || i.id.startsWith(q))
    .sort((a, b) => imageName(a).localeCompare(imageName(b)));
}

/** Whether "Remove image" is offered: only when no container uses it. */
export function imageActions(i: Pick<Image, "usedBy">): { remove: boolean; why: string | null } {
  if (i.usedBy.length) return { remove: false, why: `Used by ${i.usedBy.join(", ")}. Remove those containers first.` };
  return { remove: true, why: null };
}

/** "1 dangling", or "" when there are none. */
export function danglingSummary(list: Image[]): string {
  const n = list.filter((i) => i.dangling).length;
  return n ? `${n} dangling` : "";
}

/** The question asked before a clean-up. */
export function imageConfirm(action: ImageAction, image: Image | null, host: string, dangling: Image[] = []): { title: string; what: string; button: string; warning: string | null } {
  if (action === "remove" && image) {
    const name = imageName(image);
    return {
      title: `Remove ${name}?`,
      what: `Remove the image ${name} from ${host}. No container uses it.`,
      button: "Remove",
      warning: "A container started from it later needs it pulled or built again. Setu never forces a removal: if a container uses it after all, the runtime keeps it.",
    };
  }
  const n = dangling.length;
  return {
    title: `Remove ${n} dangling image${n === 1 ? "" : "s"}?`,
    what: `Remove untagged images on ${host}. No container uses them; they are usually left over from builds. Tagged images are kept.`,
    button: "Remove dangling",
    warning: null,
  };
}

/** The facts shown for an image. */
export function imageFacts(i: Image): [string, string][] {
  const rows: [string, string | null][] = [
    ["Repository", i.repository],
    ["Tag", i.tag],
    ["Id", i.id.slice(0, 12)],
    ["Size", i.size || null],
    ["Created", i.created || null],
    ["Used by", i.usedBy.length ? i.usedBy.join(", ") : "No container"],
  ];
  return rows.filter((r): r is [string, string] => !!r[1]);
}
