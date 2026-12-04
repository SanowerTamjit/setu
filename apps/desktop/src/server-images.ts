// The Images tab of the Server view: Docker or Podman images on a saved
// host, which containers use each, and a careful clean-up. Like every
// change, a removal shows the exact command (asked from Rust, which builds
// the same command again when it runs) and waits for a yes. Setu never
// forces a removal and never prunes tagged images.

import { confirmDialog, el, errorText } from "./dom";
import { icon } from "./icons";
import { serverContainers, serverImageAction, serverImageCommand, serverImages, type ActionResult, type ContainerRuntime, type Image, type ImageAction } from "./ipc";
import { danglingSummary, filterImages, imageActions, imageConfirm, imageCounts, imageFacts, imageName, type ImageFilter } from "./images-model";
import { confirmBody, resultBox, type PaneContext } from "./server-panes";

export class ImagesPane {
  readonly root: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly filters = new Map<ImageFilter, HTMLButtonElement>();
  private readonly list: HTMLElement;
  private readonly listNote: HTMLElement;
  private readonly prune: HTMLButtonElement;
  private readonly detail: HTMLElement;
  private images: Image[] = [];
  private runtime: ContainerRuntime | null = null;
  private filter: ImageFilter = "all";
  private selected: string | null = null;
  private loadedFor = "";
  private gen = 0;
  private result: ActionResult | null = null;

  constructor(private readonly ctx: PaneContext) {
    this.search = el("input", { type: "search", className: "srv-search", placeholder: "Filter by name or id", spellcheck: false, autocomplete: "off" });
    this.search.oninput = () => this.renderList();
    const chips = el("div", { className: "srv-filters", role: "group" });
    chips.setAttribute("aria-label", "Show");
    for (const f of ["all", "used", "unused", "dangling"] as const) {
      const b = el("button", { type: "button", className: "srv-chip" });
      b.onclick = () => {
        this.filter = f;
        this.renderList();
      };
      this.filters.set(f, b);
      chips.append(b);
    }
    this.list = el("div", { className: "srv-list", role: "listbox" });
    this.list.setAttribute("aria-label", "Images");
    this.listNote = el("p", { className: "muted srv-list-note", hidden: true });
    this.prune = el("button", { type: "button", className: "srv-action risky srv-prune", hidden: true });
    this.prune.onclick = () => void this.change("prune-dangling", null);
    this.detail = el("section", { className: "host-card srv-detail" });
    this.root = el("div", { className: "srv-body" }, el("div", { className: "host-card srv-side" }, this.search, chips, this.list, this.listNote, this.prune), this.detail);
    this.renderDetail();
  }

  /** Reads the list unless it is already there for this host. */
  async load(force = false) {
    const host = this.ctx.host();
    if (!host || (!force && this.loadedFor === host)) return;
    if (this.loadedFor !== host) {
      this.selected = null;
      this.result = null;
    }
    this.loadedFor = host;
    const gen = ++this.gen;
    this.images = [];
    this.list.replaceChildren(el("p", { className: "muted srv-loading" }, `Reading images on ${host}…`));
    this.renderDetail();
    try {
      // The container list says which runtime the server has.
      const c = await serverContainers(host, this.ctx.sudo());
      if (gen !== this.gen) return;
      this.runtime = c.runtime;
      if (!c.runtime) {
        this.renderList();
        this.detail.replaceChildren(el("div", { className: "srv-placeholder muted" }, icon("server", 28), el("p", {}, `${host} has neither Docker nor Podman. Setu reads images with the docker or podman command already on the server; it installs nothing.`)));
        return;
      }
      const r = await serverImages(host, c.runtime, this.ctx.sudo());
      if (gen !== this.gen) return;
      this.images = r.images;
      this.listNote.hidden = !r.truncated;
      this.listNote.textContent = r.truncated ? "This server has more images than Setu lists; filter to find one." : "";
      if (this.selected && !this.images.some((i) => i.id === this.selected)) this.selected = null;
      this.renderList();
      this.renderDetail();
    } catch (err) {
      if (gen !== this.gen) return;
      this.list.replaceChildren(el("p", { className: "srv-problem" }, errorText(err)));
    }
  }

  /** Forgets the list (the host changed). */
  reset() {
    this.loadedFor = "";
    this.images = [];
    this.runtime = null;
    this.selected = null;
    this.result = null;
    this.gen++;
    this.renderDetail();
  }

  focus() {
    this.search.focus();
  }

  private renderList() {
    const c = imageCounts(this.images);
    const words: Record<ImageFilter, string> = { all: "All", used: "In use", unused: "Unused", dangling: "Dangling" };
    for (const [f, b] of this.filters) {
      b.textContent = `${words[f]} ${c[f]}`;
      b.classList.toggle("current", f === this.filter);
      b.setAttribute("aria-pressed", String(f === this.filter));
    }
    this.prune.hidden = !this.runtime || c.dangling === 0;
    this.prune.textContent = `Remove dangling images (${c.dangling})`;
    const shown = filterImages(this.images, this.search.value, this.filter);
    if (!shown.length) {
      this.list.replaceChildren(el("p", { className: "muted srv-loading" }, !this.runtime ? "No container runtime." : this.images.length ? "No image matches." : "No images."));
      return;
    }
    this.list.replaceChildren(
      ...shown.map((x) => {
        const used = x.usedBy.length > 0;
        const kind = used ? "running" : x.dangling ? "busy" : "stopped";
        const label = used ? `In use (${x.usedBy.length})` : x.dangling ? "Dangling" : "Unused";
        const row = el(
          "button",
          { type: "button", className: `srv-row${x.id === this.selected ? " current" : ""}`, role: "option" },
          el("span", { className: `srv-dot state-${kind}`, title: label }),
          el("span", { className: "srv-row-text" }, el("span", { className: "srv-row-name" }, imageName(x)), el("span", { className: "srv-row-desc muted" }, `${x.size} · ${x.id.slice(0, 12)}`)),
          el("span", { className: `srv-state state-${kind}` }, label),
        );
        row.setAttribute("aria-selected", String(x.id === this.selected));
        row.onclick = () => {
          this.selected = x.id;
          this.result = null;
          this.renderList();
          this.renderDetail();
        };
        return row;
      }),
    );
  }

  private renderDetail(problem?: string) {
    const img = this.images.find((i) => i.id === this.selected) ?? null;
    const top = [...(problem ? [el("p", { className: "srv-problem" }, problem)] : []), ...(this.result ? [resultBox(this.result)] : [])];
    if (!img) {
      const summary = danglingSummary(this.images);
      this.detail.replaceChildren(
        ...top,
        el("div", { className: "srv-placeholder muted" }, icon("server", 28), el("p", {}, this.images.length ? `Pick an image to see which containers use it.${summary ? ` ${summary}: untagged images no container uses, usually left over from builds.` : ""}` : "")),
      );
      return;
    }
    const a = imageActions(img);
    const remove = el("button", { type: "button", className: "srv-action risky", disabled: !a.remove }, "Remove image");
    remove.onclick = () => void this.change("remove", img);
    this.detail.replaceChildren(
      el(
        "div",
        { className: "card-top" },
        el("span", { className: "avatar tunnel-kind" }, icon("server", 18)),
        el("div", { className: "card-heading" }, el("h2", { className: "card-name" }, imageName(img)), el("span", { className: "card-address" }, `${this.runtime === "podman" ? "Podman" : "Docker"} image`)),
      ),
      ...top,
      el("div", { className: "srv-buttons" }, remove),
      ...(a.why ? [el("p", { className: "muted srv-why" }, a.why)] : []),
      el("dl", { className: "srv-facts" }, ...imageFacts(img).flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    );
  }

  /** Shows the exact command, asks, runs it and reads the list again. */
  private async change(action: ImageAction, img: Image | null) {
    const host = this.ctx.host();
    const sudo = this.ctx.sudo();
    const runtime = this.runtime;
    if (!runtime) return;
    let command: string;
    try {
      command = await serverImageCommand(action, runtime, img?.id ?? null, sudo);
    } catch (err) {
      this.renderDetail(errorText(err));
      return;
    }
    const q = imageConfirm(action, img, host, this.images.filter((i) => i.dangling));
    if (!(await confirmDialog(q.title, confirmBody(q.what, host, command, sudo, q.warning), q.button, true, true))) return;
    let result: ActionResult;
    try {
      result = await serverImageAction(host, action, runtime, img?.id ?? null, sudo);
    } catch (err) {
      this.renderDetail(errorText(err));
      return;
    }
    if (this.ctx.host() !== host) return;
    await this.load(true);
    this.result = result;
    this.renderDetail();
  }
}
