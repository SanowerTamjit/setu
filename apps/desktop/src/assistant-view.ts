// The Assistant view: ask about terminal output, errors and commands, and
// get answers from a model the person chose (Settings → Assistant).
//
// Nothing is sent until a model is set up. Rust builds every request
// (src-tauri/src/assistant.rs): it scrubs secrets, private keys and, by
// default, host names, and "Preview" shows exactly what would go.
// Suggested commands are never run here: Insert types one line into the
// terminal without pressing Enter, and a command labelled destructive asks
// once more first. Pure logic lives in assistant-model.ts.
//
// The same class draws the panel beside the terminals (`compact`), which
// keeps its own conversation and always works with the active terminal.

import { confirmDialog, copyText, el, errorText, modal } from "./dom";
import { icon } from "./icons";
import {
  assistantAsk,
  assistantCancel,
  assistantPreview,
  assistantStatus,
  type AssistantStatus,
  type AssistantTurn,
  type HostAlias,
  type SuggestedCommand,
} from "./ipc";
import { RISK_LABEL, attachWords, commandsIn, contextSummary, coversBlock, inline, isShell, modelWords, restore, segments } from "./assistant-model";

export interface AssistantActions {
  /** The active terminal's selection, else its last lines; null without one. */
  terminalText: () => { label: string; text: string } | null;
  /** Types a command into the active terminal (one line, no Enter). */
  insert: (command: string) => boolean;
  /** Opens Settings → Assistant. */
  setup: () => Promise<void>;
  /** The panel only: the active terminal's name ("db-1", "this computer"), or null. */
  target?: () => string | null;
  /** The panel only: close it. */
  close?: () => void;
}

export interface AssistantOptions {
  /** Drawn as the narrow panel beside the terminals. */
  compact?: boolean;
}

interface Answer {
  text: string;
  aliases: HostAlias[];
  commands: SuggestedCommand[];
  error?: string;
  done: boolean;
  masked: number;
}

interface Exchange {
  question: AssistantTurn;
  answer: Answer;
}

const PREVIEWED_KEY = "setu.assistant.previewed";

let nextId = 1;

export class AssistantView {
  private status: AssistantStatus | null = null;
  private problem = "";
  private exchanges: Exchange[] = [];
  private context: { label: string; text: string } | null = null;
  private running: number | null = null;
  private readonly log: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private readonly stop: HTMLButtonElement;
  private readonly chip: HTMLElement;
  private readonly note: HTMLElement;
  private readonly model: HTMLElement;
  private readonly composer: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly attach: HTMLButtonElement;
  private readonly compact: boolean;

  constructor(
    private readonly root: HTMLElement,
    private readonly actions: AssistantActions,
    options: AssistantOptions = {},
  ) {
    this.compact = options.compact ?? false;
    this.model = el("span", { className: "muted asst-model" });
    const fresh = el("button", { type: "button", className: "with-icon" }, icon("plus", 14), el("span", {}, "New chat"));
    if (this.compact) {
      fresh.title = "New chat";
      fresh.setAttribute("aria-label", "New chat");
    }
    fresh.onclick = () => this.clear();
    const setup = el("button", { type: "button", className: "with-icon" }, icon("settings", 14), el("span", {}, "Model"));
    setup.onclick = () => void this.actions.setup().then(() => this.refresh());
    this.log = el("div", { className: "asst-log", role: "log" });
    this.log.setAttribute("aria-live", "polite");
    this.empty = el("div", { className: "asst-empty" });
    this.input = el("textarea", { className: "asst-input", rows: 3, placeholder: "Ask about an error, a log or a command…  (Enter sends, Shift+Enter for a new line)", spellcheck: false });
    this.input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.ask();
      }
    };
    const attach = el("button", { type: "button", className: "with-icon asst-attach" }, icon("terminal", 14), el("span", {}, "Use terminal output"));
    attach.title = "Attach the active terminal's selection, or its last lines";
    attach.onclick = () => this.attachTerminal();
    this.attach = attach;
    const preview = el("button", { type: "button", className: "link-button" }, this.compact ? "Preview" : "Preview what is sent");
    if (this.compact) preview.title = "Preview exactly what is sent";
    preview.onclick = () => void this.preview();
    this.send = el("button", { type: "button", className: "primary" }, "Ask");
    this.send.onclick = () => void this.ask();
    this.stop = el("button", { type: "button", hidden: true }, "Stop");
    this.stop.onclick = () => {
      if (this.running !== null) void assistantCancel(this.running);
    };
    this.chip = el("div", { className: "asst-chip-row" });
    this.note = el("p", { className: "muted asst-note" });
    this.composer = el(
      "div",
      { className: "asst-composer host-card" },
      this.chip,
      this.input,
      el("div", { className: "asst-composer-bar" }, attach, preview, el("span", { className: "spacer" }), this.stop, this.send),
      this.note,
    );
    const close = el("button", { type: "button", className: "icon-button asst-panel-close", title: "Close the panel" }, icon("close", 14));
    close.setAttribute("aria-label", "Close the assistant panel");
    close.onclick = () => this.actions.close?.();
    this.root.replaceChildren(
      el(
        "div",
        { className: "home-inner asst-inner" },
        el(
          "header",
          { className: "home-header" },
          el("div", { className: "home-title" }, el(this.compact ? "h2" : "h1", {}, "Assistant"), this.model),
          el("div", { className: "home-actions" }, fresh, setup, ...(this.compact && this.actions.close ? [close] : [])),
        ),
        this.empty,
        this.log,
        this.composer,
      ),
    );
    this.render();
  }

  focus() {
    (this.status?.settings.provider ? this.input : this.empty.querySelector("button") ?? this.input).focus();
  }

  async refresh() {
    try {
      this.status = await assistantStatus();
      this.problem = "";
    } catch (err) {
      this.problem = errorText(err);
    }
    this.render();
  }

  /** The active terminal changed: say which one "Use output" reads. */
  targetChanged() {
    if (!this.compact) return;
    const words = attachWords(this.actions.target?.() ?? null);
    const label = this.attach.querySelector("span");
    if (label) label.textContent = words;
    this.attach.disabled = !this.actions.target?.();
  }

  /** Starts a question about the active terminal's selection or output. */
  explainTerminal() {
    this.attachTerminal();
    if (this.context && this.status?.settings.provider) {
      this.input.value = this.input.value || "";
      this.input.focus();
    }
  }

  private attachTerminal() {
    const t = this.actions.terminalText();
    if (!t || !t.text.trim()) {
      this.problem = "Open a terminal with some output first (or select the text to ask about).";
    } else {
      this.context = t;
      this.problem = "";
    }
    this.render();
    this.input.focus();
  }

  private clear() {
    if (this.running !== null) void assistantCancel(this.running);
    this.exchanges = [];
    this.context = null;
    this.problem = "";
    this.render();
    this.input.focus();
  }

  /** The conversation as Rust wants it, ending with `next`. */
  private turns(next: AssistantTurn): AssistantTurn[] {
    const turns: AssistantTurn[] = [];
    for (const x of this.exchanges) {
      if (x.answer.error || !x.answer.text) continue;
      turns.push(x.question, { role: "assistant", text: restore(x.answer.text, x.answer.aliases) });
    }
    turns.push(next);
    return turns;
  }

  private next(): AssistantTurn | null {
    const text = this.input.value.trim();
    if (!text && !this.context) return null;
    return { role: "user", text, context: this.context };
  }

  private async preview(confirm = false): Promise<boolean> {
    const next = this.next() ?? { role: "user" as const, text: "(your question)" };
    let p;
    try {
      p = await assistantPreview(this.turns(next));
    } catch (err) {
      this.problem = errorText(err);
      this.render();
      return false;
    }
    return new Promise((resolve) => {
      let go = false;
      const where = this.status?.local ? "the model on this computer" : (this.status?.origin ?? "the model");
      const facts = [
        p.masked ? `${p.masked} secret${p.masked === 1 ? "" : "s"} removed` : "no secrets found",
        p.aliases.length ? `${p.aliases.length} host name${p.aliases.length === 1 ? "" : "s"} or address${p.aliases.length === 1 ? "" : "es"} hidden` : this.status?.settings.hideHosts ? "no host names found" : "host names are not hidden",
      ];
      const body = el(
        "div",
        { className: "asst-preview-body" },
        ...p.turns.map((t) => el("div", { className: `asst-preview-turn ${t.role}` }, el("strong", {}, t.role === "user" ? "You" : "Assistant"), el("pre", {}, t.text))),
        el("details", {}, el("summary", { className: "muted" }, "Instructions Setu sends with every question"), el("pre", {}, p.system)),
      );
      const send = el("button", { type: "button", className: "primary" }, "Send");
      const close = el("button", { type: "button" }, confirm ? "Cancel" : "Close");
      const dialog = el(
        "div",
        { className: "dialog asst-preview" },
        el("h2", {}, confirm ? "Send this?" : "What is sent"),
        el("p", { className: "muted" }, `Exactly this goes to ${where}: ${facts.join(", ")}.`),
        body,
        el("div", { className: "actions" }, el("span", { className: "spacer" }), close, ...(confirm ? [send] : [])),
      );
      const m = modal(dialog, () => resolve(go));
      close.onclick = m.close;
      send.onclick = () => {
        go = true;
        m.close();
      };
      (confirm ? send : close).focus();
    });
  }

  private async ask() {
    if (this.running !== null || !this.status?.settings.provider) return;
    const next = this.next();
    if (!next) {
      this.input.focus();
      return;
    }
    // The first question shows what is sent, once per computer.
    let previewed = false;
    try {
      previewed = localStorage.getItem(PREVIEWED_KEY) === "1";
    } catch {
      // Storage may be unavailable; just show the preview.
    }
    if (!previewed) {
      if (!(await this.preview(true))) return;
      try {
        localStorage.setItem(PREVIEWED_KEY, "1");
      } catch {
        // Not remembered: it shows again next time.
      }
    }
    const turns = this.turns(next);
    const answer: Answer = { text: "", aliases: [], commands: [], done: false, masked: 0 };
    this.exchanges.push({ question: next, answer });
    this.input.value = "";
    this.context = null;
    this.problem = "";
    const id = nextId++;
    this.running = id;
    this.render();
    let pending = false;
    const draw = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        this.render();
      });
    };
    try {
      await assistantAsk(id, turns, (e) => {
        if (e.kind === "started") {
          answer.aliases = e.aliases;
          answer.masked = e.masked;
        } else if (e.kind === "text") {
          answer.text += e.text;
          draw();
        } else {
          answer.commands = e.commands;
        }
      });
    } catch (err) {
      answer.error = errorText(err);
    }
    answer.done = true;
    this.running = null;
    this.render();
    this.input.focus();
  }

  private render() {
    this.targetChanged();
    const s = this.status;
    const provider = s?.settings.provider;
    this.model.textContent = provider ? modelWords(provider.model, s?.origin, s?.local ?? false) : "";
    const busy = this.running !== null;
    this.send.hidden = busy;
    this.stop.hidden = !busy;
    this.send.disabled = !provider;
    this.input.disabled = !provider;
    this.composer.hidden = !provider;
    this.empty.hidden = Boolean(provider) && (this.exchanges.length > 0 || Boolean(this.problem));
    if (!provider) {
      const go = el("button", { type: "button", className: "primary" }, "Set up a model");
      go.onclick = () => void this.actions.setup().then(() => this.refresh());
      this.empty.replaceChildren(
        el(
          "div",
          { className: "home-empty asst-welcome" },
          icon("assistant", 28),
          el("h2", {}, "Ask about errors, logs and commands"),
          el(
            "p",
            { className: "muted" },
            "Use a model on this computer (Ollama, LM Studio) or your own key for an OpenAI-compatible or Anthropic API. Nothing is sent until you set one up. Secrets and private keys are always removed first, and host names and IP addresses are hidden unless you turn that off.",
          ),
          el("p", { className: "muted" }, "The assistant never runs anything: you choose which suggested commands to type into the terminal, and press Enter yourself."),
          go,
        ),
      );
    } else if (!this.exchanges.length) {
      this.empty.replaceChildren(
        el(
          "div",
          { className: "asst-hints" },
          el("p", { className: "muted" }, "Try one of these, or type your own question:"),
          ...[
            ["Explain the last error in my terminal", true],
            ...(this.compact
              ? [["What does this command do?", true]]
              : [
                  ["Why would nginx fail to start after a config change?", false],
                  ["Write a command to find the 10 largest files under /var", false],
                ]),
          ].map(([q, ctx]) => {
            const b = el("button", { type: "button", className: "asst-hint" }, String(q));
            b.onclick = () => {
              if (ctx) this.attachTerminal();
              this.input.value = String(q);
              this.input.focus();
            };
            return b;
          }),
        ),
      );
    }

    // The context chip.
    if (this.context) {
      const remove = el("button", { type: "button", className: "asst-chip-x", title: "Do not send this" }, icon("close", 12));
      remove.setAttribute("aria-label", "Remove the attached output");
      remove.onclick = () => {
        this.context = null;
        this.render();
      };
      this.chip.replaceChildren(el("span", { className: "asst-chip" }, icon("terminal", 12), el("span", {}, contextSummary(this.context.label, this.context.text)), remove));
    } else {
      this.chip.replaceChildren();
    }
    if (s && provider) {
      const where = s.local ? "Answers come from the model on this computer; nothing leaves it." : `Questions go to ${s.origin?.replace(/:(443)$/, "") ?? "the model"}.`;
      const hidden = s.settings.hideHosts ? "Secrets, private keys, host names and IP addresses are removed first." : "Secrets and private keys are removed first; host names are sent as they are.";
      const keyNote = !s.local && !s.keySaved ? (s.vault === "locked" ? " Unlock the vault to use the saved API key." : " No API key is saved for this address.") : "";
      this.note.textContent = `${where} ${hidden}${keyNote}`;
    }

    const parts: HTMLElement[] = [];
    for (const x of this.exchanges) parts.push(this.question(x.question), this.answer(x.answer));
    if (this.problem) parts.push(el("p", { className: "srv-problem" }, this.problem));
    const atEnd = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 40;
    this.log.replaceChildren(...parts);
    this.log.hidden = !parts.length;
    if (atEnd || this.running !== null) {
      this.root.scrollTop = this.root.scrollHeight;
      if (this.compact) this.log.scrollTop = this.log.scrollHeight;
    }
  }

  private question(q: AssistantTurn): HTMLElement {
    const box = el("div", { className: "asst-q" });
    if (q.context) {
      box.append(el("details", { className: "asst-q-context" }, el("summary", {}, icon("terminal", 12), " ", contextSummary(q.context.label, q.context.text)), el("pre", {}, q.context.text)));
    }
    if (q.text) box.append(el("div", { className: "asst-q-text" }, q.text));
    return box;
  }

  private answer(a: Answer): HTMLElement {
    const box = el("div", { className: "asst-a" });
    const text = restore(a.text, a.aliases);
    for (const seg of segments(text)) {
      if (seg.kind === "text") {
        for (const para of seg.text.split(/\n{2,}/)) {
          const p = el("div", { className: "asst-p" });
          para.split("\n").forEach((line, i) => {
            if (i) p.append(el("br"));
            for (const part of inline(line)) {
              p.append(part.code ? el("code", {}, part.text) : part.bold ? el("strong", {}, part.text) : document.createTextNode(part.text));
            }
          });
          box.append(p);
        }
      } else {
        box.append(this.codeBlock(seg.text, seg.lang, seg.open, a));
      }
    }
    if (!a.done && !a.error) box.append(el("span", { className: "asst-typing", title: "Answering…" }));
    if (a.error) box.append(el("p", { className: "srv-problem" }, a.error === "stopped" ? "Stopped." : a.error));
    if (a.done && !a.error && a.masked) box.append(el("p", { className: "muted asst-meta" }, `${a.masked} secret${a.masked === 1 ? " was" : "s were"} removed before sending.`));
    return box;
  }

  private codeBlock(code: string, lang: string, open: boolean, a: Answer): HTMLElement {
    const block = el("div", { className: "asst-code" });
    const copyAll = el("button", { type: "button", className: "asst-mini" }, "Copy");
    copyAll.onclick = () => void copyText(code).then(() => flash(copyAll, "Copied"));
    block.append(el("div", { className: "asst-code-head" }, el("span", { className: "muted" }, lang || (isShell(lang) ? "shell" : "")), copyAll), el("pre", {}, code));
    if (open || !a.done || !isShell(lang)) return block;
    const cmds = commandsIn(code, a.commands);
    if (!cmds.length) return block;
    // Every line is one of the commands: show them once, as rows.
    const list = el("div", { className: "asst-cmds" });
    if (coversBlock(code, cmds)) block.replaceChildren(list);
    for (const c of cmds) {
      const insert = el("button", { type: "button", className: "asst-mini primary-soft" }, "Insert");
      insert.title = c.multiline ? "Several lines: copy it instead, so nothing runs before you read it" : "Type it into the terminal without pressing Enter";
      insert.disabled = c.multiline;
      insert.onclick = async () => {
        if (c.risk === "destructive") {
          const sure = await confirmDialog(
            "Insert a destructive command?",
            el("div", {}, el("p", {}, `Setu thinks this ${c.why}. It will be typed into the terminal but not run; read it before you press Enter.`), el("pre", { className: "asst-confirm-cmd" }, c.command)),
            "Insert",
            true,
            true,
          );
          if (!sure) return;
        }
        if (!this.actions.insert(c.command)) {
          this.problem = "Open a terminal first: Insert types into the active terminal.";
          this.render();
        }
      };
      const copy = el("button", { type: "button", className: "asst-mini" }, "Copy");
      copy.onclick = () => void copyText(c.command).then(() => flash(copy, "Copied"));
      list.append(
        el(
          "div",
          { className: `asst-cmd risk-${c.risk}` },
          el("span", { className: `asst-risk risk-${c.risk}`, title: c.why }, RISK_LABEL[c.risk]),
          el("span", { className: "asst-cmd-main" }, el("code", { className: "asst-cmd-text" }, c.command), ...(c.risk === "destructive" ? [el("span", { className: "asst-why" }, `Setu thinks this ${c.why}.`)] : [])),
          el("span", { className: "asst-cmd-tools" }, insert, copy),
        ),
      );
    }
    block.append(list);
    return block;
  }
}

function flash(b: HTMLButtonElement, text: string) {
  const old = b.textContent;
  b.textContent = text;
  window.setTimeout(() => (b.textContent = old), 1200);
}
