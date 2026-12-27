// The dialogs behind the Kubernetes tab's change buttons: how many pods,
// and which port to forward. The tab (server-kubernetes.ts) asks the final
// question with the exact command; Rust builds that command and checks
// everything again (src-tauri/src/kubernetes.rs).

import { el, errorText, field, modal } from "./dom";
import { serverKubeForwardCommand, tunnelSave, tunnelStart, tunnelsList, type KubeTarget, type Workload } from "./ipc";
import { freeLocalPort, readReplicas } from "./kubernetes-model";
import { LOOPBACK, parsePort } from "./tunnel-form";

/** Asks for a number of pods; null when cancelled. */
export function askReplicas(w: Workload): Promise<number | null> {
  return new Promise((resolve) => {
    let result: number | null = null;
    const count = el("input", { value: String(w.wanted), inputMode: "numeric", autocomplete: "off" });
    const message = el("div", { className: "dialog-message error", hidden: true });
    const cancel = el("button", { type: "button" }, "Cancel");
    const form = el(
      "form",
      { className: "dialog small" },
      el("h2", {}, `Scale ${w.name}`),
      field("Pods", count, `It is set to ${w.wanted} now, with ${w.ready} ready.`),
      message,
      el("div", { className: "actions" }, cancel, el("button", { type: "submit", className: "primary" }, "Next")),
    );
    const { close } = modal(form, () => resolve(result));
    cancel.onclick = close;
    count.focus();
    count.select();
    form.onsubmit = (e) => {
      e.preventDefault();
      const read = readReplicas(count.value, w.wanted);
      if ("error" in read) {
        message.hidden = false;
        message.textContent = read.error;
        return;
      }
      result = read.to;
      close();
    };
  });
}

const sameTarget = (a: KubeTarget | null | undefined, b: KubeTarget) =>
  !!a && a.tool === b.tool && a.context === b.context && a.namespace === b.namespace && a.kind === b.kind && a.name === b.name && a.sudo === b.sudo;

/** Asks which port to forward, shows the exact command, saves the tunnel and starts it. Resolves with its id, or null when cancelled. */
export function openForwardDialog(host: string, target: KubeTarget, ports: number[]): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    /** Ports other saved tunnels listen on. */
    let used: number[] = [];
    let typedLocal = false;
    const podPort = el("input", { value: ports.length ? String(ports[0]) : "", placeholder: "8080", inputMode: "numeric", autocomplete: "off" });
    const localPort = el("input", { placeholder: "8080", inputMode: "numeric", autocomplete: "off" });
    const name = el("input", { value: `${target.name} (${target.namespace})`.slice(0, 80), autocomplete: "off", spellcheck: false });
    const command = el("code", { className: "srv-command" });
    const message = el("div", { className: "dialog-message error", hidden: true });
    const start = el("button", { type: "submit", className: "primary" }, "Start forward");
    const cancel = el("button", { type: "button" }, "Cancel");
    const said = ports.length ? `It says it listens on ${ports.join(", ")}.` : "Its containers name no port. Type the one the app listens on.";
    const form = el(
      "form",
      { className: "dialog tunnel-dialog" },
      el("h2", {}, `Forward a port of ${target.name}`),
      el("p", { className: "muted" }, `${target.kind} in ${target.namespace} on the cluster ${target.context}.${target.kind === "Pod" ? "" : " kubectl picks one of its pods."}`),
      el("div", { className: "row even" }, field("Port of the pod", podPort, said), field("Port on this computer", localPort, "Only this computer can use it.")),
      field("Name in Tunnels", name),
      el(
        "div",
        { className: "srv-confirm" },
        el("p", { className: "muted" }, `Setu will run this on ${host}, and carry the port it opens there to this computer through SSH:`),
        command,
        ...(target.sudo ? [el("p", { className: "muted net-small" }, "sudo -n fails instead of asking for a password: Setu never types one into sudo.")] : []),
        el("p", { className: "srv-warning" }, `While it runs, any program on this computer, and anybody logged in to ${host}, can reach the pod through your cluster login.`),
      ),
      message,
      el("div", { className: "actions" }, el("span", { className: "spacer" }), cancel, start),
    );
    const { close } = modal(form, () => resolve(result));
    cancel.onclick = close;
    podPort.focus();
    podPort.select();

    const fail = (text: string) => {
      message.hidden = !text;
      message.textContent = text;
    };
    let asked = 0;
    const sync = async () => {
      const port = parsePort(podPort.value);
      if (port !== null && !typedLocal) localPort.value = String(freeLocalPort(port, used));
      const n = ++asked;
      start.disabled = true;
      if (port === null) {
        command.textContent = "…";
        return;
      }
      try {
        const text = await serverKubeForwardCommand(target, port);
        if (n !== asked) return;
        command.textContent = text;
        start.disabled = false;
        fail("");
      } catch (err) {
        if (n === asked) fail(errorText(err));
      }
    };
    podPort.oninput = () => void sync();
    localPort.oninput = () => (typedLocal = true);
    void sync();
    void tunnelsList().then(
      (r) => {
        // The one this would replace may keep its port.
        used = r.tunnels.filter((t) => t.kind !== "remote" && !(t.host === host && sameTarget(t.kube, target))).map((t) => t.bindPort);
        void sync();
      },
      () => {},
    );

    form.onsubmit = async (e) => {
      e.preventDefault();
      const port = parsePort(podPort.value);
      const local = parsePort(localPort.value);
      if (port === null) return fail("The pod's port must be a number from 1 to 65535.");
      if (local === null) return fail("The port on this computer must be a number from 1 to 65535.");
      if (!name.value.trim()) return fail("Give the tunnel a name.");
      start.disabled = true;
      try {
        // Forwarding the same port again uses the tunnel that is saved for it.
        const saved = (await tunnelsList()).tunnels.find((t) => t.host === host && t.targetPort === port && sameTarget(t.kube, target));
        const id = await tunnelSave({
          id: saved?.id ?? "",
          name: name.value.trim(),
          host,
          kind: "kubernetes",
          bindAddress: LOOPBACK,
          bindPort: local,
          targetPort: port,
          autoStart: saved?.autoStart ?? false,
          kube: target,
        });
        await tunnelStart(id);
        result = id;
        close();
      } catch (err) {
        fail(errorText(err));
        start.disabled = false;
      }
    };
  });
}
