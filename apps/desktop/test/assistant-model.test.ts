import { describe, expect, it } from "vitest";
import { commandsIn, contextSummary, coversBlock, inline, isShell, lastLines, modelWords, restore, segments } from "../src/assistant-model";
import type { SuggestedCommand } from "../src/ipc";

describe("segments", () => {
  it("splits prose and code blocks", () => {
    const s = segments("Check it:\n\n```bash\nsystemctl status nginx\n```\nThen look at logs.");
    expect(s).toEqual([
      { kind: "text", text: "Check it:" },
      { kind: "code", lang: "bash", text: "systemctl status nginx", open: false },
      { kind: "text", text: "Then look at logs." },
    ]);
  });

  it("keeps an unfinished block open while streaming", () => {
    const s = segments("Try:\n```sh\nls -la");
    expect(s[1]).toEqual({ kind: "code", lang: "sh", text: "ls -la", open: true });
  });

  it("does not treat fences inside text as blocks", () => {
    expect(segments("use ```inline``` here")).toEqual([{ kind: "text", text: "use ```inline``` here" }]);
  });
});

describe("inline", () => {
  it("finds code and bold, leaves the rest as text", () => {
    expect(inline("Run `df -h` and **then** wait <b>")).toEqual([
      { text: "Run " },
      { text: "df -h", code: true },
      { text: " and " },
      { text: "then", bold: true },
      { text: " wait <b>" },
    ]);
  });
});

describe("restore", () => {
  it("puts real names back, longest placeholder first", () => {
    const aliases = Array.from({ length: 12 }, (_, i) => ({ placeholder: `[host-${i + 1}]`, real: `h${i + 1}` }));
    expect(restore("ssh [host-1] && ssh [host-12]", aliases)).toBe("ssh h1 && ssh h12");
    expect(restore("nothing here", [])).toBe("nothing here");
  });
});

describe("commandsIn", () => {
  const cmd = (command: string): SuggestedCommand => ({ command, risk: "reads", why: "only reads", multiline: false });
  it("matches the block's commands, ignoring a $ prompt", () => {
    const all = [cmd("systemctl status nginx"), cmd("journalctl -u nginx -n 50"), cmd("df -h")];
    expect(commandsIn("$ systemctl status nginx\njournalctl -u nginx -n 50", all).map((c) => c.command)).toEqual([
      "systemctl status nginx",
      "journalctl -u nginx -n 50",
    ]);
  });
  it("knows when the commands are the whole block", () => {
    expect(coversBlock("$ df -h\n\n", [cmd("df -h")])).toBe(true);
    expect(coversBlock("# check space\ndf -h", [cmd("df -h")])).toBe(false);
  });
  it("knows shell blocks", () => {
    expect(isShell("bash")).toBe(true);
    expect(isShell("")).toBe(true);
    expect(isShell("yaml")).toBe(false);
  });
});

describe("terminal context", () => {
  it("takes the last lines and drops the blank ones under the output", () => {
    const lines = ["a", "b  ", "c", "", "  "];
    expect(lastLines(lines, 2)).toBe("b\nc");
    expect(lastLines([], 5)).toBe("");
    expect(contextSummary("Terminal output from web1", "x\ny")).toBe("Terminal output from web1 · 2 lines");
    expect(contextSummary("Selection", "x")).toBe("Selection · 1 line");
  });
});

describe("modelWords", () => {
  it("says where answers come from", () => {
    expect(modelWords("llama3.2", "http://localhost:11434", true)).toBe("llama3.2 on this computer");
    expect(modelWords("gpt-x", "https://api.openai.com:443", false)).toBe("gpt-x at api.openai.com");
    expect(modelWords("m", "https://gw.example.com:8443", false)).toBe("m at gw.example.com:8443");
  });
});

describe("the panel beside the terminal", () => {
  it("names the terminal its output button reads", async () => {
    const { attachWords } = await import("../src/assistant-model");
    expect(attachWords("db-1")).toBe("Use output from db-1");
    expect(attachWords("this computer")).toBe("Use output from this computer");
    expect(attachWords(null)).toBe("No terminal open");
    expect(attachWords("a-very-long-host-name-in-production-eu-west")).toBe("Use output from a-very-long-host-name-i…");
  });

  it("keeps its width between the limits and to half the window", async () => {
    const { PANEL_DEFAULT, PANEL_MAX, PANEL_MIN, panelWidth } = await import("../src/assistant-model");
    expect(panelWidth(null, 1600)).toBe(PANEL_DEFAULT);
    expect(panelWidth("garbage", 1600)).toBe(PANEL_DEFAULT);
    expect(panelWidth("500", 1600)).toBe(500);
    expect(panelWidth(10, 1600)).toBe(PANEL_MIN);
    expect(panelWidth(5000, 3000)).toBe(PANEL_MAX);
    // Never more than half a narrow window, but never under the minimum.
    expect(panelWidth(600, 1000)).toBe(500);
    expect(panelWidth(600, 400)).toBe(PANEL_MIN);
  });
});
