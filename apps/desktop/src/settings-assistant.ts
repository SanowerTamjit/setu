// Settings → Assistant: which model answers, its API key (kept in the
// vault) and what is hidden before sending. See assistant-view.ts.

import { el, errorText, field } from "./dom";
import { enabled, setEnabled } from "./features";
import { assistantSave, assistantSetKey, assistantStatus, assistantTest, type AssistantKind, type AssistantProvider, type AssistantStatus } from "./ipc";
import { registerSettingsSection } from "./settings-dialog";
import { openVaultDialog } from "./vault-dialog";

interface Preset {
  id: string;
  name: string;
  kind: AssistantKind;
  baseUrl: string;
  model: string;
  hint: string;
}

/** Starting points; every field can be changed. */
export const PRESETS: Preset[] = [
  { id: "ollama", name: "Ollama on this computer", kind: "openAi", baseUrl: "http://localhost:11434/v1", model: "llama3.2", hint: "Nothing leaves this computer. Install Ollama, then run “ollama pull llama3.2” (or any model you like)." },
  { id: "lmstudio", name: "LM Studio on this computer", kind: "openAi", baseUrl: "http://localhost:1234/v1", model: "", hint: "Nothing leaves this computer. Start LM Studio's local server and enter the model's name as it shows there." },
  { id: "openai", name: "OpenAI", kind: "openAi", baseUrl: "https://api.openai.com/v1", model: "", hint: "Uses your OpenAI API key. Questions and the output you attach go to OpenAI." },
  { id: "anthropic", name: "Anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "", hint: "Uses your Anthropic API key. Questions and the output you attach go to Anthropic." },
  { id: "other", name: "Another OpenAI-compatible API", kind: "openAi", baseUrl: "", model: "", hint: "Any server that speaks the OpenAI chat completions API (vLLM, llama.cpp, OpenRouter, a company gateway…). Plain http:// is only allowed on this computer." },
];

export function presetFor(p: AssistantProvider | null): Preset {
  if (!p) return PRESETS[0];
  return PRESETS.find((x) => x.kind === p.kind && x.baseUrl && x.baseUrl === p.baseUrl) ?? (p.kind === "anthropic" ? PRESETS[3] : PRESETS[4]);
}

let status: AssistantStatus | null = null;
let note: { kind: "info" | "error"; text: string } | null = null;
/** The preset chosen but not saved yet. */
let draft: Preset | null = null;

/** Called after the set-up changes, so the Assistant view can redraw. */
const listeners: (() => void)[] = [];
export function onAssistantSettings(listener: () => void) {
  listeners.push(listener);
}

registerSettingsSection({
  id: "assistant",
  desktopOnly: true,
  title: "Assistant",
  render(body, rerender) {
    if (!enabled("assistant")) {
      const on = el("button", { type: "button" }, "Turn on the assistant");
      on.onclick = () => {
        setEnabled("assistant", true);
        rerender();
      };
      body.append(
        el("h3", {}, "Assistant"),
        el("p", { className: "muted" }, "The assistant is an experimental feature and is off. Turning it on adds the Assistant view; nothing is sent anywhere until you choose a model here."),
        on,
      );
      return;
    }
    if (!status) {
      body.append(el("p", { className: "muted" }, "Loading…"));
      void assistantStatus()
        .then((s) => (status = s))
        .catch((e) => (note = { kind: "error", text: errorText(e) }))
        .then(rerender);
      return;
    }
    const s = status;
    const saved = s.settings.provider;
    const preset = draft ?? presetFor(saved);
    const same = saved && presetFor(saved).id === preset.id;

    const choice = el("select", {}, ...PRESETS.map((p) => el("option", { value: p.id, selected: p.id === preset.id }, p.name)));
    choice.onchange = () => {
      draft = PRESETS.find((p) => p.id === choice.value) ?? null;
      note = null;
      rerender();
    };
    const url = el("input", { type: "url", value: same ? saved.baseUrl : preset.baseUrl, placeholder: "https://…/v1", spellcheck: false, autocomplete: "off" });
    const model = el("input", { type: "text", value: same ? saved.model : preset.model, placeholder: preset.kind === "anthropic" ? "The model's id from Anthropic's docs" : "e.g. llama3.2", spellcheck: false, autocomplete: "off" });
    const hide = el("input", { type: "checkbox", checked: s.settings.hideHosts });
    const message = el("div", { className: `dialog-message ${note?.kind ?? ""}`, hidden: !note }, note?.text ?? "");

    const settingsNow = () => ({
      provider: { kind: preset.kind, baseUrl: url.value.trim(), model: model.value.trim() },
      hideHosts: hide.checked,
    });
    const run = async (work: () => Promise<string | void>) => {
      try {
        const text = await work();
        note = text ? { kind: "info", text } : null;
      } catch (e) {
        note = { kind: "error", text: errorText(e) };
      }
      for (const l of listeners) l();
      rerender();
    };

    const save = el("button", { type: "button", className: "primary" }, "Save");
    save.onclick = () =>
      void run(async () => {
        status = await assistantSave(settingsNow());
        draft = null;
        return "Saved. Open the Assistant view to ask a question.";
      });
    const test = el("button", { type: "button" }, "Test");
    test.title = "Saves, then sends a one-word question to check the address, model and key";
    test.onclick = () =>
      void run(async () => {
        status = await assistantSave(settingsNow());
        draft = null;
        const reply = await assistantTest();
        return `It works: the model answered “${reply || "(empty)"}”.`;
      });
    const off = el("button", { type: "button", className: "danger-button", disabled: !saved }, "Stop using this model");
    off.onclick = () =>
      void run(async () => {
        status = await assistantSave({ provider: null, hideHosts: hide.checked });
        draft = null;
        return "The assistant is not set up now; nothing will be sent. Any saved key stays in the vault until you remove it there.";
      });
    hide.onchange = () => {
      if (saved) void run(async () => void (status = await assistantSave({ provider: saved, hideHosts: hide.checked })));
    };

    // The key, kept in the vault for this address.
    const local = preset.baseUrl.startsWith("http://localhost") || (same && s.local);
    const key = el("input", { type: "password", autocomplete: "off", spellcheck: false, placeholder: s.keySaved && same ? "Saved in the vault (type to replace)" : local ? "Not needed for most local models" : "Paste your API key" });
    const saveKey = el("button", { type: "button" }, "Save key");
    saveKey.onclick = () =>
      void run(async () => {
        const typed = key.value.trim();
        if (!typed) throw new Error("paste the API key first");
        status = await assistantSave(settingsNow());
        draft = null;
        if (status.vault !== "unlocked" && !(await openVaultDialog({ unlockOnly: true, reason: "The assistant's API key is kept in the vault." }))) {
          throw new Error("the key was not saved: the vault is locked");
        }
        status = await assistantSetKey(typed);
        key.value = "";
        return "The key is saved in the vault, for this address only.";
      });
    const forget = el("button", { type: "button", className: "danger-button", disabled: !(s.keySaved && same) }, "Remove key");
    forget.onclick = () =>
      void run(async () => {
        status = await assistantSetKey(null);
        return "The key was removed from the vault.";
      });
    const keyHint =
      s.vault === "none"
        ? "Keys are kept in the vault. You will be asked to create one (a master password) the first time."
        : s.vault === "locked"
          ? "Keys are kept in the vault, which is locked; you will be asked to unlock it."
          : "Kept in the vault, for this address only: it is never sent anywhere else, and never shown again.";

    body.append(
      el("h3", {}, "Assistant"),
      el(
        "p",
        { className: "muted" },
        "Choose the model that answers questions in the Assistant view. Nothing is sent until a model is saved here, and the assistant never runs commands: you decide what to type into a terminal.",
      ),
      el(
        "div",
        { className: "asst-settings" },
        field("Model provider", choice, preset.hint),
        field("API address", url, preset.kind === "anthropic" ? "Anthropic's Messages API (…/v1/messages is added)." : "The address before /chat/completions."),
        field("Model", model),
        el("div", { className: "asst-key-row" }, field("API key", key, keyHint), el("div", { className: "asst-key-tools" }, saveKey, forget)),
      ),
      el(
        "label",
        { className: "check-row remember-row" },
        hide,
        el(
          "span",
          {},
          "Hide host names and IP addresses",
          el("small", { className: "muted" }, "Saved host names and any IP address become [host-1], [host-2]… before sending; the answer shows the real names again. Secrets and private keys are always removed."),
        ),
      ),
      message,
      el("div", { className: "pack-install asst-settings-actions" }, off, el("span", { className: "spacer" }), test, save),
    );
  },
});

/** Opens fresh next time (the vault or another window may have changed it). */
export function forgetAssistantSettings() {
  status = null;
  note = null;
  draft = null;
}
