// What the Assistant view does that does not need the DOM: splitting an
// answer into text and code blocks, putting hidden host names back, and
// choosing which terminal lines to send. See assistant-view.ts.

import type { CommandRisk, HostAlias, SuggestedCommand } from "./ipc";

export type Segment =
  | { kind: "text"; text: string }
  /** `open` while the closing fence has not arrived yet (still streaming). */
  | { kind: "code"; lang: string; text: string; open: boolean };

/** Splits a (possibly unfinished) answer into prose and fenced code blocks. */
export function segments(answer: string): Segment[] {
  const out: Segment[] = [];
  let text: string[] = [];
  let code: { lang: string; lines: string[] } | null = null;
  const flushText = () => {
    const t = text.join("\n").trim();
    if (t) out.push({ kind: "text", text: t });
    text = [];
  };
  for (const line of answer.split("\n")) {
    const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      if (code) {
        out.push({ kind: "code", lang: code.lang, text: code.lines.join("\n"), open: false });
        code = null;
      } else {
        flushText();
        code = { lang: fence[2].toLowerCase(), lines: [] };
      }
      continue;
    }
    if (code) code.lines.push(line);
    else text.push(line);
  }
  if (code) out.push({ kind: "code", lang: code.lang, text: code.lines.join("\n"), open: true });
  else flushText();
  return out;
}

export interface Inline {
  text: string;
  code?: boolean;
  bold?: boolean;
}

/** `code` and **bold** inside a line of prose; everything else is plain text. */
export function inline(line: string): Inline[] {
  const out: Inline[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > last) out.push({ text: line.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ text: m[1], code: true });
    else out.push({ text: m[2], bold: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last) });
  return out;
}

/** Puts real host names back in place of [host-1]… (longest placeholder first). */
export function restore(text: string, aliases: HostAlias[]): string {
  let out = text;
  for (const a of [...aliases].sort((x, y) => y.placeholder.length - x.placeholder.length)) {
    out = out.split(a.placeholder).join(a.real);
  }
  return out;
}

export const RISK_LABEL: Record<CommandRisk, string> = {
  reads: "Only reads",
  changes: "Makes changes",
  destructive: "Dangerous",
};

/** Shell blocks hold commands; others (yaml, nginx…) hold file contents. */
const SHELL_LANGS = new Set(["", "bash", "sh", "shell", "zsh", "console", "terminal", "shellsession", "fish"]);

export function isShell(lang: string): boolean {
  return SHELL_LANGS.has(lang);
}

/** The suggested commands that came from this code block, in order. */
export function commandsIn(block: string, commands: SuggestedCommand[]): SuggestedCommand[] {
  const lines = block
    .split("\n")
    .map((l) => l.trim().replace(/^\$ /, ""))
    .join("\n");
  return commands.filter((c) => lines.includes(c.command));
}

/** Whether the commands are everything in the block (no comments or other lines). */
export function coversBlock(block: string, commands: SuggestedCommand[]): boolean {
  const joined = commands.map((c) => c.command).join("\n");
  return block
    .split("\n")
    .map((l) => l.trim().replace(/^\$ /, ""))
    .filter(Boolean)
    .every((l) => joined.includes(l));
}

/** Most terminal lines sent when nothing is selected. */
export const CONTEXT_LINES = 80;

/**
 * The lines to send from a terminal: the last `max` lines that are not
 * blank at the end (the cursor usually sits under the output).
 */
export function lastLines(lines: string[], max = CONTEXT_LINES): string {
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  return lines
    .slice(Math.max(0, end - max), end)
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n");
}

/** "Terminal output from web1 · 42 lines". */
export function contextSummary(label: string, text: string): string {
  const n = text ? text.split("\n").length : 0;
  return `${label} · ${n === 1 ? "1 line" : `${n} lines`}`;
}

/** Where answers come from, for the header: "llama3.2 on this computer". */
export function modelWords(model: string, origin: string | undefined, local: boolean): string {
  if (local) return `${model} on this computer`;
  if (!origin) return model;
  const host = origin.replace(/^https?:\/\//, "").replace(/:(443|80)$/, "");
  return `${model} at ${host}`;
}

/** The panel's "Use output" button, naming the terminal it reads. */
export function attachWords(target: string | null): string {
  if (!target) return "No terminal open";
  return `Use output from ${target.length > 24 ? target.slice(0, 23) + "…" : target}`;
}

export const PANEL_MIN = 300;
export const PANEL_MAX = 720;
export const PANEL_DEFAULT = 380;

/** The panel's width: what was saved, kept between the limits and to at most half the window. */
export function panelWidth(saved: unknown, windowWidth: number): number {
  const n = typeof saved === "string" ? Number(saved) : typeof saved === "number" ? saved : NaN;
  const wanted = Number.isFinite(n) ? n : PANEL_DEFAULT;
  const max = Math.max(PANEL_MIN, Math.min(PANEL_MAX, Math.floor(windowWidth / 2)));
  return Math.round(Math.min(max, Math.max(PANEL_MIN, wanted)));
}
