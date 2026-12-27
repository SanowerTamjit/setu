import "@xterm/xterm/css/xterm.css";
import { transport } from "./transport";
import "./styles.css";
import { appInfo, listShells, terminalHold, windowDetach, windowTake, type ShellProfile } from "./ipc";
import type { MovedPane, TerminalTab } from "./terminal-tab";
import { PaneTab, type Direction } from "./pane-tab";
import { FilesTab } from "./files-tab";
import type { Tab } from "./tab";
import { openSshDialog, setDefaultUser, type DialogOptions } from "./ssh-dialog";
import { HostsPanel } from "./hosts-panel";
import { vaultStatus, type ContainerRuntime, type ContainerShell, type Host, type VaultStatus } from "./ipc";
import { onVaultChange, openVaultDialog } from "./vault-dialog";
import { command, registerCommand, registerProvider, runCommand, type Command } from "./commands";
import { bindingsFor, KeyDispatcher, KEYMAPS, prefixBytes } from "./keymap";
import { openPalette } from "./palette";
import { openSettings } from "./settings-dialog";
import "./settings-shells";
import "./settings-features";
import "./settings-prompts";
import "./settings-assistant";
import { bindStatusButton, startDailyChecks } from "./updates";
import { registerExtensionPanel } from "./settings-extension";
import { glyphTestCard, preloadSymbols, promptThemesOn } from "./prompt-themes";
import { pasteAllowed } from "./paste-guard";
import { openKeyManager } from "./key-manager";
import { copyText } from "./dom";
import "./known-hosts";
import { openJumpMap } from "./jump-map";
import { HostsHome } from "./hosts-home";
import { markGuideStep, showGuide } from "./guide";
import { WorkflowsView } from "./workflows-view";
import { TunnelsView } from "./tunnels-view";
import { NetView } from "./net-view";
import { MonitorView } from "./monitor-view";
import { ServerView } from "./server-view";
import { ProblemsView } from "./problems-view";
import { AssistantView } from "./assistant-view";
import { PANEL_MAX, PANEL_MIN, lastLines, panelWidth } from "./assistant-model";
import { forgetAssistantSettings, onAssistantSettings } from "./settings-assistant";
import { memoryRecording, onMemoryChange, refreshMemoryState, registerMemorySnippets } from "./work-memory";
import { memorySettings, memoryView } from "./ipc";
import { enabled, isWeb, platform } from "./features";
import { icon } from "./icons";
import { SideNav } from "./nav";
import { collapsedFrom, navGroups, type NavView } from "./nav-model";
import { loadPacks, openRolePicker, registerSnippets, startPackLinks } from "./packs";
import { loadSettings, onSettingsChange, settings, updateSettings, type LayoutName } from "./settings";
import { applyTheme, THEMES } from "./themes";
import { LAYOUTS } from "./layouts";
import { Studio, type SessionInfo } from "./studio";
import { dialogValues, describe, flushSave, loadSession, scheduleSave, SESSION_VERSION, withoutLocalPanes, type SavedPane, type SavedTab, type Session } from "./session";

const tabsEl = document.getElementById("tabs")!;
const terminalsEl = document.getElementById("terminals")!;
const newTabButton = document.getElementById("new-tab") as HTMLButtonElement;
const menuButton = document.getElementById("shell-menu-button") as HTMLButtonElement;
const menuEl = document.getElementById("shell-menu")!;
const statusShell = document.getElementById("status-shell")!;
const statusSize = document.getElementById("status-size")!;
const statusVersion = document.getElementById("status-version")!;
const sidebarEl = document.getElementById("sidebar")!;
const sidebarButton = document.getElementById("sidebar-button") as HTMLButtonElement;
sidebarButton.replaceChildren(icon("sidebar", 16));
const statusVault = document.getElementById("status-vault") as HTMLButtonElement;
const statusFiles = document.getElementById("status-files") as HTMLButtonElement;
const statusUpdate = document.getElementById("status-update") as HTMLButtonElement;
statusFiles.onclick = () => void openFiles();

const tabs: Tab[] = [];
let active: Tab | null = null;
let shells: ShellProfile[] = [];
let localUser = "";

/** The terminal that keyboard actions apply to: the focused pane of a terminal tab. */
function terminalOf(tab: Tab | null): TerminalTab | null {
  return tab instanceof PaneTab ? tab.focused : null;
}

function createPaneTab(saved?: SavedTab, setUp?: (pane: TerminalTab, saved: SavedPane) => void) {
  return new PaneTab(
    terminalsEl,
    {
      onChange: () => {
        renderTabs();
        renderStatus();
      },
      onResize: (t) => {
        if (t === active) renderStatus();
      },
    },
    saved,
    setUp,
  );
}

/** The open terminal tabs as session.json stores them (Files tabs are not kept). */
function snapshot(): Session {
  const kept = tabs.filter((t): t is PaneTab => t instanceof PaneTab);
  const activeIndex = active instanceof PaneTab ? kept.indexOf(active) : -1;
  return { version: SESSION_VERSION, tabs: kept.map((t) => t.save()), active: Math.max(0, activeIndex) };
}

/** Set once the saved session has been put back, so it is not overwritten while loading. */
let restoring = true;

/** A window opened for a moved tab; only the main window saves the session. */
const detachedToken = new URLSearchParams(location.search).get("detached");
const isMainWindow = detachedToken === null;

interface MovedTab {
  layout: SavedTab;
  panes: MovedPane[];
}

/** Moves a tab, with its running shells, into a new window of its own. */
async function detachTab(tab: Tab | null = active) {
  if (!(tab instanceof PaneTab)) return;
  const panes = tab.panes;
  const ids = panes.flatMap((p) => (p.sessionId !== null && !p.hasExited ? [p.sessionId] : []));
  const payload: MovedTab = { layout: tab.save(), panes: panes.map((p) => p.handOver()) };
  await terminalHold(ids);
  try {
    await windowDetach(JSON.stringify(payload), tab.title);
  } catch (err) {
    // The window did not open: keep the tab here, showing output again.
    for (const p of panes) {
      const moved = payload.panes[panes.indexOf(p)];
      if (moved.sessionId !== null) void p.takeOver({ ...moved, scrollback: "" });
    }
    reportMoveError(tab, err);
    return;
  }
  const i = tabs.indexOf(tab);
  tabs.splice(i, 1);
  await tab.dispose(true);
  if (active === tab) {
    active = null;
    const next = tabs[Math.min(i, tabs.length - 1)];
    if (next) activate(next);
  }
  if (tabs.length === 0) await newTab();
  renderTabs();
  renderStatus();
}

function reportMoveError(tab: PaneTab, err: unknown) {
  tab.focused.term.write(`\r\n\x1b[31mCould not move this tab to a new window: ${String(err)}\x1b[0m\r\n`);
}

/** In a window opened for a moved tab: takes the tab over. */
async function receiveTab(token: string): Promise<boolean> {
  const text = await windowTake(token).catch(() => null);
  if (!text) return false;
  const moved = JSON.parse(text) as MovedTab;
  let i = 0;
  const groups = new Map<number, object>();
  const tab: PaneTab = createPaneTab(moved.layout, (pane, s) => {
    const m = moved.panes[i++];
    if (s.kind === "ssh") {
      if (!groups.has(s.group)) groups.set(s.group, {});
      if (!m || m.sessionId === null) {
        pane.waitForReconnect(s.connection, s.label, groups.get(s.group)!, () => reconnectPane(tab, pane));
        return;
      }
      pane.connection = s.connection;
      pane.label = s.label;
      pane.connectionGroup = groups.get(s.group)!;
    }
    if (m) void pane.takeOver(m);
  });
  tabs.push(tab);
  activate(tab);
  return true;
}

function renderTabs() {
  if (!restoring && isMainWindow) scheduleSave(snapshot);
  if (view === "hosts") hostsHome.render();
  studio.render();
  tabsEl.replaceChildren(
    ...tabs.map((tab, i) => {
      const el = document.createElement("div");
      el.className = "tab" + (tab === active ? " active" : "") + (tab.hasExited ? " exited" : "");
      el.setAttribute("role", "tab");
      el.setAttribute("aria-selected", String(tab === active));
      el.title = tab.tooltip;
      if (tab instanceof FilesTab) el.classList.add("files");
      el.onclick = () => activate(tab);
      // Drag a tab out of the window to give it a window of its own.
      if (tab instanceof PaneTab) {
        el.draggable = true;
        el.ondragend = (e) => {
          const outside =
            e.screenX < window.screenX ||
            e.screenY < window.screenY ||
            e.screenX > window.screenX + window.outerWidth ||
            e.screenY > window.screenY + window.outerHeight;
          if (outside && (e.screenX !== 0 || e.screenY !== 0)) void detachTab(tab);
        };
      }
      el.onauxclick = (e) => {
        if (e.button === 1) void closeTab(tab);
      };

      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = tab.title;

      const index = document.createElement("span");
      index.className = "tab-index";
      index.textContent = String(i + 1);

      const close = document.createElement("button");
      close.className = "tab-close";
      close.textContent = "×";
      close.title = "Close tab (Ctrl+Shift+W)";
      close.setAttribute("aria-label", `Close ${tab.title}`);
      close.onclick = (e) => {
        e.stopPropagation();
        void closeTab(tab);
      };

      if (tab instanceof PaneTab && tab.paneCount > 1) {
        const panes = document.createElement("span");
        panes.className = "tab-panes";
        panes.textContent = `⊞ ${tab.paneCount}`;
        panes.title = `${tab.paneCount} panes`;
        label.after(panes);
        el.append(index, label, panes, close);
      } else {
        el.append(index, label, close);
      }
      return el;
    }),
  );
}

function renderStatus() {
  studio.render();
  if (!active) {
    statusShell.textContent = "";
    statusSize.textContent = "";
    return;
  }
  statusShell.textContent = active.detail;
  statusSize.textContent = active.sizeLabel;
  const term = terminalOf(active);
  panel.targetChanged();
  statusFiles.hidden = !(term && term.isRemote && !term.hasExited && term.sessionId !== null);
}

function activate(tab: Tab) {
  if (view !== "terminals") showView("terminals");
  if (active && active !== tab) active.hide();
  active = tab;
  tab.show();
  renderTabs();
  renderStatus();
}

async function newTab(shellId: string | null = null) {
  const tab = createPaneTab();
  tabs.push(tab);
  activate(tab);
  try {
    await tab.focused.start(shellId ?? settings().defaultShell);
  } catch (err) {
    tab.focused.term.write(`\x1b[31mCould not start the shell: ${String(err)}\x1b[0m\r\n`);
  }
  renderTabs();
  renderStatus();
}

/**
 * Asks for connection details (or uses a saved host's), then connects in a
 * new tab. `label` names the tab, for saved hosts.
 */
async function newSshTab(options: DialogOptions = {}, label?: string, then?: (tab: TerminalTab) => void) {
  await openSshDialog(async (request) => {
    const tab = createPaneTab();
    const previous = active;
    tabs.push(tab);
    activate(tab);
    try {
      await tab.focused.startSsh(request);
      if (label) {
        tab.title = label;
        tab.focused.label = label;
      }
      renderTabs();
      renderStatus();
      markGuideStep("connect", label);
      then?.(tab.focused);
    } catch (err) {
      // Remove the half-open tab; the dialog shows what went wrong.
      tabs.splice(tabs.indexOf(tab), 1);
      await tab.dispose();
      active = null;
      if (previous) activate(previous);
      renderTabs();
      throw err;
    }
  }, options);
  // The dialog took focus (even when hidden); give it back to the terminal.
  active?.focus();
}

/** Opens a shell inside a container in a new tab; the tab goes away if it fails. */
async function containerShellTab(host: string, runtime: ContainerRuntime, container: string, shell: ContainerShell, sudo: boolean) {
  const tab = createPaneTab();
  const previous = active;
  tabs.push(tab);
  activate(tab);
  try {
    await tab.focused.startContainerShell(host, runtime, container, shell, sudo);
    tab.title = tab.focused.title;
    renderTabs();
    renderStatus();
    tab.focused.focus();
  } catch (err) {
    tabs.splice(tabs.indexOf(tab), 1);
    await tab.dispose();
    active = null;
    if (previous) activate(previous);
    renderTabs();
    // Back to the Server view, where the container shows why the shell did
    // not open (a policy refusal, a lost connection): on the Terminals view
    // the person would see nothing at all.
    showView("server");
    throw err;
  }
}

/** Connects to a saved host, asking only for what the host file can't hold. */
function connectHost(host: Host, then?: (tab: TerminalTab) => void) {
  const authKind = ({ auto: "default", agent: "agent", key: "keyFile", password: "password" } as const)[host.auth ?? "auto"];
  void newSshTab(
    {
      title: `Connect to ${host.name}`,
      autoConnect: true,
      prefill: {
        host: host.host,
        port: String(host.port ?? 22),
        user: host.user || localUser,
        authKind,
        keyPath: host.key_file ?? "~/.ssh/id_ed25519",
        jump: host.jump ?? "",
      },
    },
    host.name,
    then,
  );
}

/** Opens a Files tab (SFTP) on an SSH tab's connection. */
async function openFiles(from: TerminalTab | null = terminalOf(active)) {
  if (!from || !from.isRemote || from.sessionId === null || from.hasExited) return;
  const tab = new FilesTab(terminalsEl, from.sessionId, from.title, () => {
    renderTabs();
    renderStatus();
  });
  tabs.push(tab);
  activate(tab);
  try {
    await tab.start();
    tab.focus();
    markGuideStep("files", from.label ?? undefined);
  } catch (err) {
    const message = document.createElement("div");
    message.className = "files-error";
    message.textContent = `Could not open files on ${from.title}: ${String(err)}`;
    tab.element.replaceChildren(message);
  }
  renderStatus();
}

const hostsPanel = new HostsPanel(sidebarEl, {
  connect: (host) => connectHost(host),
  files: (host) => connectHost(host, (tab) => void openFiles(tab)),
  defaultUser: () => localUser,
});

/** Open panes connected to a saved host, for the cards' status. */
function openCount(host: Host) {
  return tabs
    .filter((t): t is PaneTab => t instanceof PaneTab)
    .flatMap((t) => t.panes)
    .filter((p) => p.isRemote && p.label === host.name && !p.hasExited && p.sessionId !== null).length;
}

const hostsHomeEl = document.getElementById("hosts-home")!;
const hostsHome = new HostsHome(hostsHomeEl, hostsPanel, {
  connect: (host) => connectHost(host),
  files: (host) => connectHost(host, (tab) => void openFiles(tab)),
  map: () => void openJumpMap(hostsPanel.hosts, (h) => connectHost(h)),
  defaultUser: () => localUser,
  openCount,
  guide: (step, host) => {
    if (step === "host") return void hostsPanel.editHost(null);
    if (step === "tunnel") return showView("tunnels");
    if (step === "problems") {
      showView("problems");
      return void problems.check([]);
    }
    if (!host) return;
    if (step === "connect") {
      showView("terminals");
      connectHost(host);
    } else if (step === "files") {
      showView("terminals");
      // Over a connection that is already open, else connect first.
      const open = tabs
        .filter((t): t is PaneTab => t instanceof PaneTab)
        .flatMap((t) => t.panes)
        .find((p) => p.isRemote && p.label === host.name && !p.hasExited && p.sessionId !== null);
      if (open) void openFiles(open);
      else connectHost(host, (tab) => void openFiles(tab));
    } else if (step === "monitor") {
      showView("monitor");
      monitor.add(host.name, true);
    } else if (step === "server") {
      showView("server");
      server.open(host.name, "services");
    }
  },
});

const workflowsEl = document.getElementById("workflows")!;
const workflows = new WorkflowsView(workflowsEl, { hosts: () => hostsPanel.hosts });

const tunnelsEl = document.getElementById("tunnels")!;
const tunnels = new TunnelsView(tunnelsEl, { hosts: () => hostsPanel.hosts, showHosts: () => showView("hosts") });

const networkEl = document.getElementById("network")!;
const network = new NetView(networkEl, { hosts: () => hostsPanel.hosts });

const monitorEl = document.getElementById("monitor")!;
const monitor = new MonitorView(monitorEl, { hosts: () => hostsPanel.hosts, showHosts: () => showView("hosts"), autostart: isMainWindow && enabled("monitoring") });

const serverEl = document.getElementById("server")!;
const server = new ServerView(serverEl, { hosts: () => hostsPanel.hosts, showHosts: () => showView("hosts"), openContainerShell: containerShellTab, showTunnels: () => showView("tunnels") });

const problemsEl = document.getElementById("problems")!;
const problems = new ProblemsView(problemsEl, {
  hosts: () => hostsPanel.hosts,
  showHosts: () => showView("hosts"),
  open: (a) => {
    if (a.kind === "service" || a.kind === "disk") {
      showView("server");
      server.open(a.host, a.kind === "service" ? "services" : "disk", a.kind === "service" ? a.unit : undefined);
    } else if (a.kind === "monitor") {
      showView("monitor");
      monitor.add(a.host, true);
    } else if (a.kind === "workflow") {
      showView("workflows");
      void workflows.show(a.workflow, a.run);
    } else {
      const host = hostsPanel.hosts.find((h) => h.name === a.host);
      if (host) {
        showView("terminals");
        connectHost(host);
      }
    }
  },
  badge: (text) => setBadge("problems", text),
});

/** The active terminal's selection, else its last lines (for the assistant). */
function terminalText() {
  const pane = terminalOf(active);
  if (!pane) return null;
  const where = pane.isRemote ? (pane.label ?? "a server") : "this computer";
  const selection = pane.term.getSelection();
  if (selection.trim()) return { label: `Selected text from ${where}`, text: selection };
  const buffer = pane.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
  return { label: `Terminal output from ${where}`, text: lastLines(lines) };
}

/** Types a suggested command into the active terminal: one line, no Enter. */
function insertCommand(command: string) {
  const pane = terminalOf(active);
  if (!pane) return false;
  showView("terminals");
  // Typed, not run: one line only, so nothing runs before Enter.
  pane.term.paste(command.replace(/[\r\n]+/g, " ").trim());
  pane.focus();
  return true;
}

function assistantSetup() {
  forgetAssistantSettings();
  return openSettings("assistant");
}

const assistantEl = document.getElementById("assistant")!;
const assistant = new AssistantView(assistantEl, { terminalText, insert: insertCommand, setup: assistantSetup });

// The same assistant as a panel beside the terminals, with its own chat.
const PANEL_OPEN_KEY = "setu.assistantPanel";
const PANEL_WIDTH_KEY = "setu.assistantPanelWidth";
const panelEl = document.getElementById("assistant-panel")!;
const panelResize = document.getElementById("assistant-resize")!;
const statusAssistant = document.getElementById("status-assistant") as HTMLButtonElement;
let panelOpen = false;
try {
  panelOpen = localStorage.getItem(PANEL_OPEN_KEY) === "1";
} catch {
  // Closed unless remembered.
}
const panel = new AssistantView(
  panelEl,
  {
    terminalText,
    insert: insertCommand,
    setup: assistantSetup,
    target: () => {
      const pane = terminalOf(active);
      if (!pane || pane.hasExited) return null;
      return pane.isRemote ? (pane.label ?? pane.title) : "this computer";
    },
    close: () => setPanel(false),
  },
  { compact: true },
);

function savedPanelWidth() {
  try {
    return localStorage.getItem(PANEL_WIDTH_KEY);
  } catch {
    return null;
  }
}

function applyPanelWidth(width: number) {
  panelEl.style.width = `${width}px`;
  panelResize.setAttribute("aria-valuenow", String(width));
}

/** Shows the panel when it is open, the feature is on and the terminals are showing. */
function syncPanel() {
  const shown = panelOpen && enabled("assistant") && view === "terminals";
  const was = !panelEl.hidden;
  panelEl.hidden = !shown;
  panelResize.hidden = !shown;
  statusAssistant.hidden = !enabled("assistant");
  statusAssistant.setAttribute("aria-pressed", String(panelOpen));
  statusAssistant.classList.toggle("on", panelOpen);
  if (shown) applyPanelWidth(panelWidth(savedPanelWidth(), window.innerWidth));
  if (shown !== was) {
    active?.refit();
    if (shown) void panel.refresh();
  }
}

function setPanel(open: boolean, focus = true) {
  panelOpen = open;
  try {
    localStorage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Remembered for this run only.
  }
  if (open && view !== "terminals") showView("terminals");
  syncPanel();
  if (!focus) return;
  if (open) panel.focus();
  else active?.focus();
}

statusAssistant.onclick = () => setPanel(!panelOpen);

// Drag the panel's left edge to resize it; arrow keys work too.
panelResize.setAttribute("aria-valuemin", String(PANEL_MIN));
panelResize.setAttribute("aria-valuemax", String(PANEL_MAX));
function resizePanel(width: number) {
  const w = panelWidth(width, window.innerWidth);
  applyPanelWidth(w);
  try {
    localStorage.setItem(PANEL_WIDTH_KEY, String(w));
  } catch {
    // Remembered for this run only.
  }
  active?.refit();
}
panelResize.onpointerdown = (e) => {
  e.preventDefault();
  panelResize.setPointerCapture(e.pointerId);
  const startX = e.clientX;
  const startW = panelEl.getBoundingClientRect().width;
  panelResize.onpointermove = (m) => resizePanel(startW + (startX - m.clientX));
  panelResize.onpointerup = () => {
    panelResize.onpointermove = null;
    panelResize.onpointerup = null;
  };
};
panelResize.onkeydown = (e) => {
  const w = panelEl.getBoundingClientRect().width;
  if (e.key === "ArrowLeft") resizePanel(w + 20);
  else if (e.key === "ArrowRight") resizePanel(w - 20);
  else return;
  e.preventDefault();
};
window.addEventListener("resize", () => {
  if (!panelEl.hidden) applyPanelWidth(panelWidth(savedPanelWidth(), window.innerWidth));
});

onAssistantSettings(() => {
  void assistant.refresh();
  if (!panelEl.hidden) void panel.refresh();
});

/** The count of errors and warnings on the Problems entry, in both layouts. */
function setBadge(id: "problems", text: string) {
  nav.badge(id, text);
}

// The hosts view, workflows, tunnels, network tools and the terminals share the space right of the navigation.
type View = NavView;
let view: View = "terminals";
let sidebarWanted = true;

function showView(next: View) {
  if (next === view) {
    if (next === "hosts") hostsHome.focusSearch();
    return;
  }
  view = next;
  const hosts = next === "hosts";
  hostsHomeEl.hidden = !hosts;
  workflowsEl.hidden = next !== "workflows";
  tunnelsEl.hidden = next !== "tunnels";
  networkEl.hidden = next !== "network";
  monitorEl.hidden = next !== "monitor";
  serverEl.hidden = next !== "server";
  problemsEl.hidden = next !== "problems";
  assistantEl.hidden = next !== "assistant";
  terminalsEl.hidden = next !== "terminals";
  syncPanel();
  syncSidebar();
  sidebarButton.hidden = next !== "terminals";
  nav.setCurrent(next);
  studio.render();
  if (hosts) {
    hostsHome.render();
    hostsHome.focusSearch();
  } else if (next === "workflows") {
    void workflows.refresh().then(() => workflows.focus());
  } else if (next === "tunnels") {
    void tunnels.refresh().then(() => tunnels.focus());
  } else if (next === "network") {
    network.refresh();
    network.focus();
  } else if (next === "monitor") {
    monitor.refresh();
    monitor.focus();
  } else if (next === "server") {
    server.refresh();
    server.focus();
  } else if (next === "problems") {
    void problems.refresh().then(() => problems.focus());
  } else if (next === "assistant") {
    void assistant.refresh().then(() => assistant.focus());
  } else {
    active?.refit();
    active?.focus();
  }
}

// ---- Side navigation (both layouts) ----

const NAV_KEY = { classic: "setu.nav.classic", studio: "setu.nav.studio" } as const;
const navEl = document.getElementById("rail")!;
const nav = new SideNav(navEl, {
  open: (item) => {
    if (item.kind === "view") showView(item.id as NavView);
    else if (item.id === "keys") void runCommand("keys.open");
    else if (item.id === "snippets") void runCommand("snippets.open");
    else if (item.id === "vault") void runCommand("vault.open");
  },
  run: (id) => void runCommand(id),
  shortcut: (id) => shortcut(id),
  collapsedChanged: (collapsed) => {
    try {
      localStorage.setItem(NAV_KEY[layout], collapsed ? "collapsed" : "expanded");
    } catch {
      // Remembering the width is a convenience only.
    }
    if (!terminalsEl.hidden) active?.refit();
  },
});
// A tab moved into its own window is just terminals.
navEl.hidden = !isMainWindow;

/** Draws the navigation for the features that are on and the active keymap. */
function buildRail() {
  nav.setGroups(
    navGroups({
      workflows: enabled("workflows"),
      tunnels: enabled("tunnels"),
      networkTools: enabled("networkTools"),
      monitoring: enabled("monitoring"),
      serverManagement: enabled("serverManagement"),
      problems: enabled("problems"),
      assistant: enabled("assistant"),
    }, platform()),
  );
}

/** Folds the navigation to icons as remembered for this layout. */
function syncNav() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(NAV_KEY[layout]);
  } catch {
    // Use the layout's default.
  }
  nav.setCollapsed(collapsedFrom(saved, layout));
  const other = LAYOUTS.find((l) => l.id !== layout);
  if (other) nav.setOtherLayout(`layout.${other.id}`, `${other.name} layout`);
}

function toggleNav() {
  nav.setCollapsed(!nav.collapsed);
  try {
    localStorage.setItem(NAV_KEY[layout], nav.collapsed ? "collapsed" : "expanded");
  } catch {
    // Remembering the width is a convenience only.
  }
  if (!terminalsEl.hidden) active?.refit();
}
hostsPanel.onChange(() => {
  hostsHome.render();
  network.refresh();
  monitor.refresh();
  if (view === "server") server.refresh();
  if (view === "problems") void problems.refresh();
});

// ---- Layouts: Classic (rail + tab bar) and Studio (title bar + navigator) ----

function sessionInfo(tab: Tab): SessionInfo {
  if (tab instanceof FilesTab) return { kind: "files", panes: 1, live: !tab.hasExited };
  const pane = terminalOf(tab);
  const panes = tab instanceof PaneTab ? tab.paneCount : 1;
  if (pane?.isRemote) {
    const live = pane.sessionId !== null && !pane.hasExited && !pane.awaitingReconnect;
    return { kind: "ssh", panes, live, label: pane.label ?? undefined };
  }
  return { kind: "local", panes, live: !tab.hasExited };
}

const studio: Studio = new Studio({
  tabs: () => tabs,
  active: () => active,
  view: () => view,
  info: sessionInfo,
  activate: (tab) => activate(tab),
  close: (tab) => void closeTab(tab),
  newTab: () => void newTab(),
  shellMenu: (e) => {
    e.stopPropagation();
    toggleMenu();
  },
  palette: () => void showPalette(),
  run: (id) => void runCommand(id),
  can: (id) => {
    if (id === "files.open") return isRemote();
    if (id === "tab.detach") return active instanceof PaneTab && isMainWindow;
    return isTerminal();
  },
  shortcut: (id) => shortcut(id),
});
// The Problems badge: findings from Monitoring and workflows change without
// a check, so read the (local, cheap) list now and then.
if (isMainWindow && enabled("problems")) {
  void problems.refresh();
  window.setInterval(() => {
    if (!document.hidden) void problems.refresh();
  }, 20_000);
}
{
  const app = document.getElementById("app")!;
  app.append(studio.titlebar, studio.navigator);
  document.querySelector(".workspace")!.prepend(studio.header);
}

/** Pieces both layouts show, and where Classic keeps them. */
const shared = [sidebarEl, menuEl, statusVault, document.getElementById("status-prefix")!, statusUpdate].map((node) => ({
  node,
  parent: node.parentElement!,
  next: node.nextSibling,
}));
const studioSlots = [studio.hostsSlot, studio.menuSlot, studio.statusSlot, studio.prefixSlot, studio.statusSlot];
let layout: LayoutName = "classic";

function applyLayout(next: LayoutName) {
  layout = next;
  document.documentElement.dataset.layout = next;
  // Moved back in reverse so each one's saved neighbour is in place again.
  if (next === "studio") shared.forEach((s, i) => studioSlots[i].append(s.node));
  else for (const s of [...shared].reverse()) s.parent.insertBefore(s.node, s.next);
  toggleMenu(false);
  syncNav();
  syncSidebar();
  studio.render();
  if (!terminalsEl.hidden) active?.refit();
}

/**
 * Classic hides the hosts sidebar when it is turned off; Studio hides the
 * whole navigator instead and keeps the hosts tree inside it.
 */
function syncSidebar() {
  if (layout === "studio") {
    // The tree is the navigator's list of hosts, so it stays beside the cards too.
    sidebarEl.hidden = false;
    studio.navigator.hidden = !sidebarWanted;
    studio.render();
  } else {
    sidebarEl.hidden = view !== "terminals" || !sidebarWanted;
    studio.navigator.hidden = false;
  }
}

function renderVault(status: VaultStatus) {
  const state = status.unlocked ? "unlocked" : status.exists ? "locked" : "none";
  const label = { unlocked: "Vault unlocked", locked: "Vault locked", none: "Set up vault" }[state];
  statusVault.replaceChildren(
    Object.assign(document.createElement("span"), { className: `dot ${state}` }),
    label,
  );
}
onVaultChange(renderVault);
statusVault.onclick = async () => {
  await openVaultDialog();
  active?.focus();
};


const SIDEBAR_KEY = "setu.sidebar";
function setSidebar(open: boolean) {
  sidebarWanted = open;
  syncSidebar();
  sidebarButton.setAttribute("aria-pressed", String(open));
  try {
    localStorage.setItem(SIDEBAR_KEY, open ? "open" : "closed");
  } catch {
    // Remembering the sidebar is a convenience only.
  }
  active?.refit();
}
sidebarButton.onclick = () => setSidebar(!sidebarWanted);

async function closeTab(tab: Tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  await tab.dispose();
  if (active === tab) {
    active = null;
    const next = tabs[Math.min(i, tabs.length - 1)];
    if (next) activate(next);
  }
  if (tabs.length === 0) await newTab();
  renderTabs();
  renderStatus();
}

/** Splits the active tab's focused pane. */
async function splitActive(direction: Direction) {
  if (!(active instanceof PaneTab)) return;
  await active.split(direction);
}

/** Ctrl+Shift+W: closes the focused pane of a split, otherwise the tab. */
async function closeActive() {
  if (!active) return;
  if (active instanceof PaneTab && (await active.closePane())) return;
  await closeTab(active);
}

function cycle(delta: number) {
  if (!active || tabs.length < 2) return;
  const i = tabs.indexOf(active);
  activate(tabs[(i + delta + tabs.length) % tabs.length]);
}

/** Everything a new tab can start: your profiles first, then detected shells. */
function launchable(): { id: string; name: string; detail: string }[] {
  // The web build has no local shells.
  if (isWeb()) return [];
  const names = new Map(shells.map((s) => [s.id, s.name]));
  return [
    ...settings().shellProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      detail: `${names.get(p.base) ?? p.base} profile`,
    })),
    ...shells.map((s) => ({ id: s.id, name: s.name, detail: s.program })),
  ];
}

// Shell picker menu
function menuSpan(text: string, className = ""): HTMLSpanElement {
  const span = document.createElement("span");
  if (className) span.className = className;
  span.textContent = text;
  return span;
}

function renderMenu() {
  const ssh = document.createElement("button");
  ssh.className = "menu-item";
  ssh.setAttribute("role", "menuitem");
  ssh.append(menuSpan("New SSH connection…"), menuSpan("Ctrl+Shift+O", "muted"));
  ssh.onclick = () => {
    toggleMenu(false);
    void newSshTab();
  };
  const separator = document.createElement("div");
  separator.className = "menu-separator";
  const splitItem = (label: string, keys: string, direction: Direction) => {
    const item = document.createElement("button");
    item.className = "menu-item";
    item.setAttribute("role", "menuitem");
    item.append(menuSpan(label), menuSpan(keys, "muted"));
    item.onclick = () => {
      toggleMenu(false);
      void splitActive(direction);
    };
    return item;
  };
  const separator2 = document.createElement("div");
  separator2.className = "menu-separator";
  menuEl.replaceChildren(
    ssh,
    separator2,
    splitItem("Split right", shortcut("pane.splitRight") ?? "", "right"),
    splitItem("Split down", shortcut("pane.splitDown") ?? "", "down"),
    separator,
    ...launchable().map((shell) => {
      const item = document.createElement("button");
      item.className = "menu-item";
      item.setAttribute("role", "menuitem");
      item.append(menuSpan(shell.name), menuSpan(shell.detail, "muted"));
      item.onclick = () => {
        toggleMenu(false);
        void newTab(shell.id);
      };
      return item;
    }),
  );
}

function toggleMenu(open = menuEl.hidden) {
  menuEl.hidden = !open;
  menuButton.setAttribute("aria-expanded", String(open));
}

newTabButton.onclick = () => void newTab();
menuButton.onclick = (e) => {
  e.stopPropagation();
  toggleMenu();
};
document.addEventListener("click", () => toggleMenu(false));

// ---- Commands, keymaps and the palette ----

function focusPane(dx: number, dy: number) {
  if (active instanceof PaneTab && active.paneCount > 1) active.focusNeighbour(dx, dy);
}

const isTerminal = () => terminalOf(active) !== null;
// Alt+arrow keys move cards on the task board, so pane focus only takes them in the terminals view.
const inTerminals = () => view === "terminals";
const isRemote = () => {
  const t = terminalOf(active);
  return !!t && t.isRemote && t.sessionId !== null && !t.hasExited;
};

for (const c of [
  { id: "palette.open", title: "Show all commands", run: () => showPalette() },
  { id: "tab.new", title: "New tab", category: "Tab", when: () => !isWeb(), run: () => newTab() },
  { id: "ssh.new", title: "New SSH connection…", category: "Connect", run: () => newSshTab() },
  { id: "pane.splitRight", title: "Split right", category: "Pane", when: isTerminal, run: () => splitActive("right") },
  { id: "pane.splitDown", title: "Split down", category: "Pane", when: isTerminal, run: () => splitActive("down") },
  { id: "pane.close", title: "Close pane", category: "Pane", run: () => closeActive() },
  { id: "pane.focusLeft", when: inTerminals, title: "Focus pane on the left", category: "Pane", run: () => focusPane(-1, 0) },
  { id: "pane.focusRight", when: inTerminals, title: "Focus pane on the right", category: "Pane", run: () => focusPane(1, 0) },
  { id: "pane.focusUp", when: inTerminals, title: "Focus pane above", category: "Pane", run: () => focusPane(0, -1) },
  { id: "pane.focusDown", when: inTerminals, title: "Focus pane below", category: "Pane", run: () => focusPane(0, 1) },
  { id: "tab.detach", title: "Move tab to a new window", category: "Tab", keywords: "detach window", when: () => active instanceof PaneTab, run: () => detachTab() },
  { id: "tab.close", title: "Close tab", category: "Tab", run: () => (active ? closeTab(active) : undefined) },
  { id: "tab.next", title: "Next tab", category: "Tab", run: () => cycle(1) },
  { id: "tab.previous", title: "Previous tab", category: "Tab", run: () => cycle(-1) },
  {
    id: "hosts.search",
    title: "Search saved hosts",
    category: "Hosts",
    run: () => {
      if (view === "hosts") return hostsHome.focusSearch();
      if (!sidebarWanted) setSidebar(true);
      hostsPanel.focusSearch();
    },
  },
  { id: "view.hosts", title: "Go to hosts", category: "View", keywords: "cards home servers", run: () => showView("hosts") },
  { id: "view.terminals", title: "Go to terminals", category: "View", run: () => showView("terminals") },
  { id: "view.workflows", title: "Go to workflows", category: "View", keywords: "automation runbook pipeline flow", when: () => enabled("workflows"), run: () => showView("workflows") },
  { id: "view.tunnels", title: "Go to tunnels", category: "View", keywords: "port forward socks proxy -L -R -D", when: () => enabled("tunnels"), run: () => showView("tunnels") },
  { id: "view.network", title: "Go to network tools", category: "View", keywords: "port check tcp ping dns lookup nslookup dig wake on lan wol", when: () => enabled("networkTools"), run: () => showView("network") },
  { id: "view.monitor", title: "Go to monitoring", category: "View", keywords: "cpu memory ram disk usage load network top metrics", when: () => enabled("monitoring"), run: () => showView("monitor") },
  { id: "view.assistant", title: "Go to the assistant", category: "View", keywords: "ai llm chat ask explain help model ollama openai anthropic", when: () => enabled("assistant"), run: () => showView("assistant") },
  {
    id: "assistant.explain",
    title: "Ask the assistant about this terminal's output or selection",
    category: "Terminal",
    keywords: "ai explain error llm help why failed",
    when: () => enabled("assistant") && isTerminal(),
    run: () => {
      // In the panel beside it, reading the terminal before focus moves.
      setPanel(true, false);
      panel.explainTerminal();
    },
  },
  {
    id: "assistant.panel",
    title: "Show or hide the assistant beside the terminal",
    category: "View",
    keywords: "ai llm chat side panel ask explain help",
    when: () => enabled("assistant"),
    run: () => setPanel(!panelOpen),
  },
  { id: "view.problems", title: "Go to problems", category: "View", keywords: "health check failed services disk full alerts diagnostics issues reboot clock ntp", when: () => enabled("problems"), run: () => showView("problems") },
  { id: "view.server", title: "Go to server management", category: "View", keywords: "systemd systemctl services service journal logs journalctl start stop restart reload enable disable", when: () => enabled("serverManagement"), run: () => showView("server") },
  {
    id: "view.board",
    title: "Open the task board",
    category: "View",
    keywords: "kanban todo cards tasks jobs",
    when: () => enabled("workflows"),
    run: () => {
      showView("workflows");
      workflows.setMode("board");
      workflows.focus();
    },
  },
  {
    id: "view.memory",
    title: "Open work memory and suggestions",
    category: "View",
    keywords: "history automate repeated routine suggestions snippets ai",
    when: () => !isWeb() && enabled("workflows") && enabled("workMemory"),
    run: () => {
      showView("workflows");
      workflows.setMode("memory");
      workflows.focus();
    },
  },
  {
    id: "memory.toggle",
    title: "Pause or resume remembering commands",
    category: "Work memory",
    keywords: "record history privacy",
    when: () => !isWeb() && enabled("workMemory"),
    run: async () => {
      const v = await memoryView();
      await memorySettings({ ...v.settings, recording: !v.settings.recording });
      await refreshMemoryState();
      if (view === "workflows") await workflows.refresh();
    },
  },
  {
    id: "workflow.new",
    title: "New workflow",
    category: "Workflows",
    keywords: "automation runbook pipeline flow",
    when: () => enabled("workflows"),
    run: () => {
      showView("workflows");
      void workflows.create();
    },
  },
  { id: "sidebar.toggle", title: "Show or hide the hosts sidebar", category: "View", run: () => setSidebar(!sidebarWanted) },
  { id: "nav.toggle", title: "Show or hide names in the navigation", category: "View", keywords: "sidebar rail menu collapse expand fold labels compact", when: () => isMainWindow, run: () => toggleNav() },
  { id: "find.open", title: "Find in scrollback", category: "Terminal", when: isTerminal, run: () => terminalOf(active)?.findBar.open() },
  { id: "files.open", title: "Open Files (SFTP) on this server", category: "Files", when: isRemote, run: () => openFiles() },
  { id: "settings.open", title: "Open settings", category: "Settings", keywords: "preferences options", run: () => openSettings().then(() => active?.focus()) },
  { id: "settings.updates", title: "Check for updates", category: "Settings", keywords: "update upgrade new version release", when: () => enabled("updates"), run: () => openSettings("updates").then(() => active?.focus()) },
  { id: "settings.shells", title: "Shell profiles", category: "Settings", keywords: "wsl environment variables folder default shell", when: () => !isWeb(), run: () => openSettings("shells").then(() => active?.focus()) },
  {
    id: "terminal.copy",
    title: "Copy selection",
    category: "Terminal",
    run: async () => {
      const text = terminalOf(active)?.term.getSelection();
      if (text) await copyText(text);
    },
  },
  {
    id: "terminal.paste",
    title: "Paste",
    category: "Terminal",
    run: async () => {
      const pane = terminalOf(active);
      const text = await navigator.clipboard.readText().catch(() => "");
      if (pane && text && (await pasteAllowed(pane.term, text))) pane.term.paste(text);
      pane?.focus();
    },
  },
  { id: "secrets.toggle", title: "Hide secrets in output: turn on or off", category: "Terminal", keywords: "mask redact password token privacy", run: () => updateSettings({ maskSecrets: !settings().maskSecrets }) },
  { id: "hosts.jumpMap", title: "Jump-host map", category: "Hosts", keywords: "bastion proxyjump topology diagram", run: () => openJumpMap(hostsPanel.hosts, (h) => connectHost(h)).then(() => active?.focus()) },
  { id: "hosts.import", title: "Import hosts", category: "Hosts", keywords: "putty mobaxterm termius csv ansible inventory ssh config", run: () => hostsPanel.openImport() },
  { id: "packs.open", title: "Packs and snippets", category: "Settings", keywords: "role pack install snippet", when: () => !isWeb(), run: () => openSettings("packs").then(() => active?.focus()) },
  {
    id: "guide.show",
    title: "Show the get started guide",
    category: "Help",
    keywords: "tour welcome onboarding checklist help new first steps tutorial",
    when: () => enabled("gettingStarted"),
    run: () => {
      showGuide();
      showView("hosts");
    },
  },
  { id: "role.choose", title: "Choose your role", category: "Settings", keywords: "sysadmin devops secops netops pack", when: () => !isWeb(), run: () => openRolePicker().then(() => active?.focus()) },
  { id: "keys.open", title: "Manage SSH keys", category: "SSH", keywords: "keygen ed25519 rsa agent fingerprint public key", when: () => !isWeb(), run: () => openKeyManager().then(() => active?.focus()) },
  { id: "knownHosts.open", title: "Known hosts", category: "SSH", keywords: "known_hosts host key fingerprint forget remove", run: () => openKeyManager("known-hosts").then(() => active?.focus()) },
  { id: "snippets.open", title: "Insert a snippet", category: "Snippets", keywords: "snippet command template", run: () => showPalette("Snippet ") },
  { id: "vault.open", title: "Open the vault", category: "Vault", when: () => !isWeb(), run: () => openVaultDialog().then(() => active?.focus()) },
] satisfies Command[]) {
  registerCommand(c);
}

registerCommand({
  id: "prompts.check",
  title: "Prompt check (icons, Powerline, colours)",
  category: "Terminal",
  keywords: "powerlevel10k p10k starship oh my posh zsh nerd font glyph powerline icons test",
  run: () => {
    const pane = terminalOf(active);
    if (!pane) return;
    // Written to the screen only; the shell never sees it.
    pane.term.write(glyphTestCard() + "\r\n");
    pane.focus();
  },
});
registerCommand({
  id: "prompts.settings",
  title: "Prompt themes and colour schemes",
  category: "Settings",
  keywords: "powerlevel10k p10k starship oh my posh oh my zsh itermcolors windows terminal alacritty base16 import scheme",
  when: () => !isWeb(),
  run: () => openSettings("prompts").then(() => active?.focus()),
});
registerProvider(() =>
  promptThemesOn()
    ? [{ name: "", title: "Follow the app theme" }, ...settings().colorSchemes.map((c) => ({ name: c.name, title: c.name }))].map((c) => ({
        id: `scheme:${c.name}`,
        title: c.title,
        category: "Terminal colours",
        keywords: "colour color scheme imported",
        run: () => updateSettings({ colorScheme: c.name }),
      }))
    : [],
);

for (const t of THEMES) {
  registerCommand({
    id: `theme.${t.id}`,
    title: t.name,
    category: "Theme",
    keywords: `color colour appearance ${t.description}`,
    run: () => updateSettings({ theme: t.id }),
  });
}
for (const l of LAYOUTS) {
  registerCommand({
    id: `layout.${l.id}`,
    title: `${l.name} layout`,
    category: "Layout",
    keywords: `layout view window ui switch ${l.description}`,
    run: () => updateSettings({ layout: l.id }),
  });
}
for (const k of KEYMAPS) {
  registerCommand({
    id: `keymap.${k.id}`,
    title: k.name,
    category: "Keybindings",
    keywords: `keymap shortcuts ${k.description}`,
    run: () => updateSettings({ keymap: k.id }),
  });
}

registerProvider(() =>
  hostsPanel.hosts.map((host) => ({
    id: `connect:${host.name}`,
    title: host.name,
    category: "Connect",
    keywords: `ssh ${host.user ?? ""}@${host.host} ${host.folder ?? ""} ${(host.tags ?? []).join(" ")}`,
    run: () => connectHost(host),
  })),
);
const insertSnippet = (command: string) => {
  const pane = terminalOf(active);
  if (!pane) return;
  // Typed, not run: the person reads it, edits placeholders, then presses Enter.
  // One line only, so nothing runs before Enter even without bracketed paste.
  pane.term.paste(command.replace(/[\r\n]+/g, " ").trim());
  pane.focus();
};
registerSnippets(insertSnippet);
registerMemorySnippets(insertSnippet);
const statusMemory = document.getElementById("status-memory") as HTMLButtonElement;
statusMemory.onclick = () => void runCommand("view.memory");
onMemoryChange(() => (statusMemory.hidden = !memoryRecording()));
registerProvider(() =>
  launchable().map((shell) => ({
    id: `shell:${shell.id}`,
    title: shell.name,
    category: "New tab",
    keywords: shell.detail,
    run: () => newTab(shell.id),
  })),
);
registerProvider(() =>
  tabs.map((tab, i) => ({
    id: `goto:${i}`,
    title: `${i + 1}. ${tab.title}`,
    category: "Go to tab",
    run: () => activate(tab),
  })),
);

const statusPrefix = document.getElementById("status-prefix")!;
const keys = new KeyDispatcher((prefix) => {
  statusPrefix.hidden = !prefix;
  statusPrefix.textContent = prefix ? `${prefix} …` : "";
});
let bindings = bindingsFor("default");

function applyKeymap() {
  bindings = bindingsFor(settings().keymap);
  keys.setBindings(bindings);
  renderMenu();
  // The navigation's tooltips show the shortcuts.
  buildRail();
}

/** The first shortcut for a command in the active keymap, for menus and the palette. */
function shortcut(id: string): string | undefined {
  return bindings[id]?.[0];
}

const RECENT_KEY = "setu.recentCommands";
function recentCommands(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}
function noteRecent(id: string) {
  try {
    const next = [id, ...recentCommands().filter((x) => x !== id)].slice(0, 12);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Recent commands are a convenience.
  }
}

let paletteOpen = false;
async function showPalette(initial?: string) {
  if (paletteOpen) return;
  paletteOpen = true;
  await openPalette({ shortcut, recent: recentCommands, onRun: noteRecent, initial });
  paletteOpen = false;
  if (!document.querySelector(".overlay")) active?.focus();
}
document.getElementById("status-palette")!.onclick = () => void showPalette();
document.getElementById("status-settings")!.onclick = () => void runCommand("settings.open");

// Keyboard shortcuts come from the active keymap. Ctrl+Shift (Cmd on macOS)
// and the Vim/Emacs prefixes keep plain keys for the shell.
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape" && !menuEl.hidden) {
      toggleMenu(false);
      return;
    }
    // Dialogs and the palette handle their own keys.
    if (document.querySelector(".overlay")) return;
    // In a text field (hosts search, find), Ctrl+X and friends keep their usual meaning.
    const t = e.target as HTMLElement | null;
    const inField = !!t && (t.tagName === "INPUT" || (t.tagName === "TEXTAREA" && !t.classList.contains("xterm-helper-textarea")));
    const result = keys.handle(e, !inField);
    if (!result) return;
    if ("passPrefix" in result) {
      const term = terminalOf(active);
      const bytes = prefixBytes(result.passPrefix);
      if (term && bytes) {
        e.preventDefault();
        term.term.input(bytes);
      }
      return;
    }
    // A shortcut whose command does not apply here leaves the key to the page.
    if ("command" in result && command(result.command)?.when?.() === false) return;
    e.preventDefault();
    e.stopPropagation();
    if ("command" in result) {
      noteRecent(result.command);
      void runCommand(result.command);
    }
  },
  { capture: true },
);

// A hidden terminal area measures 0 wide; fitting then would shrink every shell.
new ResizeObserver(() => {
  if (!terminalsEl.hidden && terminalsEl.clientWidth > 0) active?.refit();
}).observe(terminalsEl);

/**
 * Reconnects a restored SSH pane: the connect dialog stays hidden unless it
 * needs something (a password, a passphrase, a new host key). The other
 * panes of the tab that shared this connection then open shells on it.
 */
function reconnectPane(tab: PaneTab, pane: TerminalTab) {
  const connection = pane.connection;
  const group = pane.connectionGroup;
  if (!connection) return;
  const name = pane.label ?? describe(connection);
  void openSshDialog(
    async (request) => {
      await pane.startSsh(request);
      pane.connectionGroup = group;
      if (pane.label) pane.title = pane.label;
      renderTabs();
      renderStatus();
      for (const other of tab.panes) {
        if (other !== pane && other.awaitingReconnect && other.connectionGroup === group) {
          void other.startSshFrom(pane).catch((err) => {
            other.term.write(`\x1b[31mCould not open the pane: ${String(err)}\x1b[0m\r\n`);
          });
        }
      }
    },
    { title: `Reconnect to ${name}`, autoConnect: true, prefill: dialogValues(connection) },
  ).then(() => pane.focus());
}

/** Reopens last time's tabs: local shells start, SSH panes wait for Enter. */
function restoreSession(session: Session) {
  for (const saved of session.tabs) {
    // One object per saved connection group, shared by its panes.
    const groups = new Map<number, object>();
    const tab: PaneTab = createPaneTab(saved, (pane, s) => {
      if (s.kind === "local") {
        // Never on the web: there is no local shell to start.
        if (isWeb()) return;
        void pane.start(s.shellId).catch((err) => {
          pane.term.write(`\x1b[31mCould not start the shell: ${String(err)}\x1b[0m\r\n`);
        });
      } else {
        if (!groups.has(s.group)) groups.set(s.group, {});
        pane.waitForReconnect(s.connection, s.label, groups.get(s.group)!, () => reconnectPane(tab, pane));
      }
    });
    tabs.push(tab);
  }
  activate(tabs[session.active] ?? tabs[0]);
}

window.addEventListener("beforeunload", () => flushSave());

onSettingsChange((s, changed) => {
  if (changed.theme) applyTheme(s.theme);
  // A step ticked off, or the guide hidden, shows on the Hosts screen at once.
  if ((changed.guide || changed.features) && view === "hosts") hostsHome.render();
  if (changed.keymap) applyKeymap();
  if (changed.layout) applyLayout(s.layout);
  if (changed.shellProfiles) renderMenu();
  // The Features switch for work memory hides its tab and indicator at once.
  if (changed.features) {
    statusMemory.hidden = !memoryRecording();
    // Views turned on or off appear or go at once.
    buildRail();
    if (enabled("problems")) void problems.refresh();
    studio.render();
    if (view === "assistant" && !enabled("assistant")) showView("terminals");
    syncPanel();
  }
});

async function boot() {
  const [info, found] = await Promise.all([appInfo(), listShells(), loadSettings(), isWeb() ? Promise.resolve() : loadPacks()]);
  // Before the first terminal draws, so the GPU renderer caches real icons.
  await preloadSymbols();
  applyTheme(settings().theme);
  // Drawn once settings are in: an experimental view is off by default.
  buildRail();
  applyLayout(settings().layout);
  // After settings: the assistant flag decides whether the panel can show.
  syncPanel();
  // After settings: the work memory switch lives there.
  void refreshMemoryState();
  shells = found;
  localUser = info.user;
  setDefaultUser(info.user);
  let sidebar = "open";
  try {
    sidebar = localStorage.getItem(SIDEBAR_KEY) ?? "open";
  } catch {
    // Default to open.
  }
  setSidebar(sidebar !== "closed");
  void hostsPanel.reload();
  if (!isWeb()) {
    void vaultStatus().then(renderVault);
    void transport().listen<VaultStatus>("vault-status", renderVault);
  }
  statusVersion.textContent = `Setu ${info.edition ? info.edition + " " : ""}${info.version} · ${info.os}`;
  void registerExtensionPanel();
  applyKeymap();
  // After settings: whether install links are on is a feature flag.
  // Packs, the updater and the keychain are desktop-only: none of them starts on the web.
  if (!isWeb()) {
    startPackLinks();
    bindStatusButton(statusUpdate);
    // One window checks: the main one, and only if daily checks are turned on.
    if (isMainWindow) startDailyChecks();
  } else {
    newTabButton.hidden = true;
    statusVault.hidden = true;
    statusUpdate.hidden = true;
  }
  if (detachedToken !== null && (await receiveTab(detachedToken))) {
    restoring = false;
    renderTabs();
    return;
  }
  const loaded = isMainWindow ? await loadSession() : null;
  const session = loaded && isWeb() ? withoutLocalPanes(loaded) : loaded;
  if (session) {
    restoreSession(session);
  } else if (!isWeb()) {
    // Plug and play: a working terminal on first launch, no wizard.
    await newTab();
  }
  restoring = false;
  renderTabs();
  // Asked once, over a working terminal, and easy to skip.
  if (!isWeb() && settings().role === null) {
    await openRolePicker();
    active?.focus();
  }
}

void boot();
