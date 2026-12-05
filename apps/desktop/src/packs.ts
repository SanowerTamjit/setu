// Packs in the app: which are on, their snippets in the palette, the role
// picker shown on first launch, and Settings → Packs.

import { transport } from "./transport";
import { registerProvider } from "./commands";
import { el, errorText, modal } from "./dom";
import { enabled } from "./features";
import { packFetch, packInspect, packInstall, packLinksTake, packRemove, packsList, type PackInspected, type PackView } from "./ipc";
import { installNotes, shortKey, sourcePlace } from "./pack-model";
import { settings, updateSettings } from "./settings";
import { openSettings, registerSettingsSection } from "./settings-dialog";

export const ROLES = [
  { id: "sysadmin", name: "System administrator", note: "Servers, services, disks, logs, users and updates", ready: true },
  { id: "devops", name: "DevOps engineer", note: "Pipelines, containers, Kubernetes, infrastructure as code", ready: false },
  { id: "secops", name: "Security operations", note: "Hardening, audits, incident response", ready: false },
  { id: "netops", name: "Network engineer", note: "Routers, switches, firewalls and VLANs", ready: false },
  { id: "itops", name: "IT operations", note: "Desktops, accounts and the service desk", ready: false },
] as const;

let packs: PackView[] = [];

export async function loadPacks() {
  packs = await packsList().catch(() => []);
  return packs;
}

/** On unless turned off by hand; a built-in role pack follows the chosen role. */
export function packEnabled(p: PackView) {
  const manual = settings().packs[p.id];
  if (manual !== undefined) return manual;
  if (p.builtIn && p.kind === "role-pack") return p.roles.includes(settings().role ?? "");
  return true;
}

/** Puts snippets in the palette; picking one types it into the terminal without running it. */
export function registerSnippets(insert: (command: string) => void) {
  registerProvider(() =>
    packs.filter(packEnabled).flatMap((p) =>
      p.contributes.snippets.map((s) => ({
        id: `snippet:${p.id}:${s.id}`,
        title: s.title,
        category: "Snippet",
        keywords: `${s.command} ${(s.tags ?? []).join(" ")} ${p.name}`,
        run: () => insert(s.command),
      })),
    ),
  );
}

/** The first-launch question: which role? Resolves once answered or skipped. */
export function openRolePicker(): Promise<void> {
  return new Promise((resolve) => {
    let chosen: string = settings().role && settings().role !== "none" ? settings().role! : "sysadmin";
    const list = el(
      "div",
      { className: "choice-list" },
      ...ROLES.map((r) => {
        const radio = el("input", { type: "radio", name: "role", checked: r.id === chosen, disabled: !r.ready });
        radio.onchange = () => (chosen = r.id);
        return el(
          "label",
          { className: "choice" + (r.ready ? "" : " disabled") },
          radio,
          el(
            "span",
            {},
            el("strong", {}, r.name, ...(r.ready ? [] : [el("span", { className: "badge" }, "Later release")])),
            el("small", { className: "muted" }, r.note),
          ),
        );
      }),
    );
    const go = el("button", { type: "submit", className: "primary" }, "Continue");
    const skip = el("button", { type: "button" }, "Skip for now");
    const form = el(
      "form",
      { className: "dialog role-dialog" },
      el("h2", {}, "Welcome to Setu"),
      el("p", { className: "muted" }, "What kind of work do you do? Setu turns on the matching pack: snippets for everyday jobs, in the command palette. You can change this later in Settings."),
      list,
      el("div", { className: "actions" }, skip, el("span", { className: "spacer" }), go),
    );
    const { close } = modal(form, resolve);
    // Escape counts as skipping, so the question is not asked again.
    const answer = (role: string) => {
      updateSettings({ role });
      close();
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      answer(chosen);
    };
    skip.onclick = () => answer("none");
    go.focus();
  });
}

function readFile(): Promise<string | null> {
  return new Promise((resolve) => {
    // WebKitGTK only opens the file chooser for an input in the page.
    const input = el("input", { type: "file", accept: ".json,.setupack,application/json", hidden: true });
    document.body.append(input);
    input.onchange = async () => {
      resolve((await input.files?.[0]?.text()) ?? null);
      input.remove();
    };
    input.oncancel = () => {
      resolve(null);
      input.remove();
    };
    input.click();
  });
}

function packCard(p: PackView, rerender: () => void, flash: (t: string, e?: boolean) => void) {
  const toggle = el("input", { type: "checkbox", checked: packEnabled(p) });
  toggle.onchange = () => {
    updateSettings({ packs: { ...settings().packs, [p.id]: toggle.checked } });
    rerender();
  };
  const remove = el("button", { type: "button", className: "danger-button" }, "Remove");
  remove.onclick = async () => {
    try {
      await packRemove(p.id);
      const next = { ...settings().packs };
      delete next[p.id];
      updateSettings({ packs: next });
      await loadPacks();
      rerender();
    } catch (err) {
      flash(errorText(err), true);
    }
  };
  const n = p.contributes.snippets.length;
  return el(
    "div",
    { className: "pack-card" },
    el(
      "label",
      { className: "pack-head" },
      toggle,
      el(
        "span",
        { className: "pack-title" },
        el("strong", {}, p.name),
        el("small", { className: "muted" }, `${p.id} · ${p.version}${p.builtIn ? " · built in" : ""}`),
      ),
    ),
    ...(p.description ? [el("p", { className: "muted pack-desc" }, p.description)] : []),
    el(
      "div",
      { className: "pack-facts" },
      el("span", { className: "badge" }, `${n} ${n === 1 ? "snippet" : "snippets"}`),
      el("span", { className: "badge" }, p.permissions.length ? `Asks for: ${p.permissions.join(", ")}` : "Asks for no permissions"),
      ...(p.builtIn
        ? []
        : p.publisher
          ? [el("span", { className: "badge new", title: `Signed by ${p.publisher}` }, `Signed · ${shortKey(p.publisher)}`)]
          : [el("span", { className: "badge changed", title: "Installed from an unsigned file" }, "Unsigned")]),
      ...(p.builtIn ? [] : [el("span", { className: "spacer" }), remove]),
    ),
  );
}

/** What a pack is and who it is from, shown before it is installed. */
function previewCard(inspected: PackInspected, source?: string) {
  const { manifest, publisher } = inspected;
  const notes = installNotes(inspected);
  const shown = manifest.contributes.snippets.slice(0, 6);
  return el(
    "div",
    { className: "pack-card install" },
    el("strong", {}, `${manifest.name} ${manifest.version}`),
    el("small", { className: "muted" }, manifest.id),
    ...(source ? [el("p", { className: "pack-publisher" }, el("strong", {}, "From: "), el("code", {}, source))] : []),
    el(
      "p",
      { className: "pack-publisher" },
      el("strong", {}, "Publisher: "),
      ...(publisher ? [el("code", {}, publisher), el("br"), el("small", { className: "muted" }, notes.source)] : [notes.source]),
    ),
    ...notes.warnings.map((w) => el("p", { className: "pack-warning" }, w)),
    ...(manifest.description ? [el("p", { className: "pack-desc" }, manifest.description)] : []),
    el(
      "p",
      {},
      el("strong", {}, "Permissions: "),
      manifest.permissions.length ? manifest.permissions.join(", ") : "none. It only adds snippets; nothing in it runs until you press Enter.",
    ),
    el("p", { className: "muted" }, `Adds ${manifest.contributes.snippets.length} snippets, such as:`),
    el("ul", { className: "snippet-preview" }, ...shown.map((s) => el("li", {}, el("span", {}, s.title), el("code", {}, s.command)))),
  );
}

function installPreview(
  body: HTMLElement,
  text: string,
  inspected: PackInspected,
  done: (installed: boolean) => void,
  flash: (t: string, e?: boolean) => void,
) {
  const { manifest } = inspected;
  const notes = installNotes(inspected);
  const install = el("button", { type: "button", className: "primary" }, notes.action);
  const cancel = el("button", { type: "button" }, "Cancel");
  cancel.onclick = () => done(false);
  install.onclick = async () => {
    install.disabled = true;
    try {
      await packInstall(text);
      flash(`Installed ${manifest.name} ${manifest.version}. Its snippets are in the command palette.`);
      done(true);
    } catch (err) {
      flash(errorText(err), true);
      install.disabled = false;
    }
  };
  body.replaceChildren(
    el("h3", {}, `Install ${manifest.name}?`),
    previewCard(inspected),
    el("div", { className: "actions" }, el("span", { className: "spacer" }), cancel, install),
  );
}

registerSettingsSection({
  id: "packs",
  desktopOnly: true,
  title: "Packs",
  render(body, rerender) {
    const message = el("div", { className: "dialog-message", hidden: true });
    const flash = (text: string, error = false) => {
      message.textContent = text;
      message.className = `dialog-message ${error ? "error" : "info"}`;
      message.hidden = false;
    };
    const role = ROLES.find((r) => r.id === settings().role);
    const change = el("button", { type: "button" }, "Change role…");
    change.onclick = async () => {
      await openRolePicker();
      rerender();
    };
    const install = el("button", { type: "button" }, "Install from file…");
    install.onclick = async () => {
      const text = await readFile();
      if (!text) return;
      try {
        const inspected = await packInspect(text);
        const { manifest } = inspected;
        // A message from an earlier file does not belong to this one.
        message.hidden = true;
        installPreview(body, text, inspected, async (installed) => {
          if (installed) await loadPacks();
          rerender();
          if (installed) {
            const again = body.querySelector<HTMLElement>(".dialog-message");
            if (again) {
              again.textContent = `Installed ${manifest.name} ${manifest.version}. Its snippets are in the command palette.`;
              again.className = "dialog-message info";
              again.hidden = false;
            }
          }
        }, flash);
        body.prepend(message);
      } catch (err) {
        flash(errorText(err), true);
      }
    };
    body.append(
      message,
      el("h3", {}, "Your role"),
      el("div", { className: "inline-field" }, el("span", {}, role ? role.name : "Not chosen"), change),
      el("h3", {}, "Packs"),
      ...packs.map((p) => packCard(p, rerender, flash)),
      el("div", { className: "pack-install" }, install, el("small", { className: "muted" }, "A pack is one file: a signed .setupack, or a plain .json manifest. Snippets type a command into the terminal; you press Enter.")),
    );
  },
});

// ---- setu://install links ----

/** One dialog per link, one at a time. */
function linkDialog(link: string): Promise<void> {
  return new Promise((resolve) => {
    const body = el("div", { className: "pack-link-body" });
    const actions = el("div", { className: "actions" });
    const dialog = el("div", { className: "dialog pack-link-dialog" }, el("h2", {}, "Install a pack from a link?"), body, actions);
    const { close } = modal(dialog, resolve);
    const closeButton = (label = "Close") => {
      const b = el("button", { type: "button" }, label);
      b.onclick = close;
      return b;
    };
    const fail = (text: string) => {
      body.replaceChildren(el("div", { className: "dialog-message error" }, text));
      actions.replaceChildren(el("span", { className: "spacer" }), closeButton());
    };

    if (!enabled("packLinks")) {
      const features = el("button", { type: "button", className: "primary" }, "Open Features");
      features.onclick = () => {
        close();
        void openSettings("features");
      };
      body.replaceChildren(
        el("p", {}, "A web page or app asked Setu to install a pack. Install links are an experimental feature and are turned off, so nothing was downloaded."),
        el("p", { className: "muted" }, "To use them, turn on Pack install links in Settings → Features, then open the link again."),
      );
      actions.replaceChildren(el("span", { className: "spacer" }), closeButton(), features);
      return;
    }

    body.replaceChildren(el("p", { className: "muted" }, "Downloading and checking the pack…"));
    actions.replaceChildren(el("span", { className: "spacer" }), closeButton("Cancel"));
    packFetch(link).then(
      ({ text, source, inspected }) => {
        const notes = installNotes(inspected);
        const install = el("button", { type: "button", className: "primary" }, notes.action);
        install.onclick = async () => {
          install.disabled = true;
          try {
            const m = await packInstall(text);
            await loadPacks();
            body.replaceChildren(el("div", { className: "dialog-message info" }, `Installed ${m.name} ${m.version} from ${sourcePlace(source)}. Its snippets are in the command palette.`));
            actions.replaceChildren(el("span", { className: "spacer" }), closeButton("Done"));
          } catch (err) {
            fail(errorText(err));
          }
        };
        body.replaceChildren(previewCard(inspected, source));
        actions.replaceChildren(el("span", { className: "spacer" }), closeButton("Cancel"), install);
        install.focus();
      },
      (err) => fail(`Setu could not install from this link: ${errorText(err)}`),
    );
  });
}

let linksBusy = false;

async function takeLinks() {
  if (linksBusy) return;
  linksBusy = true;
  try {
    for (;;) {
      const links = await packLinksTake().catch(() => [] as string[]);
      if (!links.length) break;
      for (const link of links) await linkDialog(link);
    }
  } finally {
    linksBusy = false;
  }
}

/** Shows links that started Setu, and ones that arrive while it is open. */
export function startPackLinks() {
  void transport().listen("pack-link", () => void takeLinks());
  void takeLinks();
}
