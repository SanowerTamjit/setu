// Typed wrappers around the Rust commands in src-tauri/src/terminals.rs.

import { transport } from "./transport";

export type ShellKind =
  | "bash"
  | "zsh"
  | "fish"
  | "sh"
  | "pwsh"
  | "windowspowershell"
  | "cmd"
  | "wsl"
  | "other";

export interface ShellProfile {
  id: string;
  name: string;
  kind: ShellKind;
  program: string;
  args: string[];
}

export interface AppInfo {
  version: string;
  os: string;
  /** Local login name, the default SSH user. */
  user: string;
  /** Set by builds with extensions, e.g. "Enterprise". */
  edition?: string;
}

export type PanelStatus = "ok" | "warning" | "error";

export interface PanelSection {
  title: string;
  status?: PanelStatus;
  note?: string;
  rows: [string, string][];
  lines?: string[];
  actions?: { id: string; label: string }[];
}

export interface PanelView {
  title: string;
  sections: PanelSection[];
}

/** The settings page a build with extensions adds; `null` in the open-source build. */
export const extensionPanel = () => transport().call<PanelView | null>("extension_panel");
export const extensionAction = (id: string) => transport().call<{ message: string }>("extension_action", { id });

export const appInfo = () => transport().call<AppInfo>("app_info");

export const listShells = () => transport().call<ShellProfile[]>("list_shells");

export interface OpenedTerminal {
  id: number;
  shell: ShellProfile;
}

/**
 * Starts a shell in a new pseudo-terminal. Output arrives as raw bytes on
 * `onOutput`; `onExit` fires once with the exit code when the shell ends.
 */
function channels(onOutput: (data: Uint8Array) => void, onExit: (code: number) => void) {
  const output = transport().stream<ArrayBuffer | number[]>();
  output.onmessage = (msg) =>
    onOutput(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
  const exit = transport().stream<number>();
  exit.onmessage = onExit;
  return { onOutput: output, onExit: exit };
}

/** Keeps these sessions' output while their tab moves to another window. */
export const terminalHold = (ids: number[]) => transport().call<void>("terminal_hold", { ids });

/** Shows a running session in this window, starting with what it printed meanwhile. */
export function terminalAttach(id: number, onOutput: (data: Uint8Array) => void, onExit: (code: number) => void) {
  return transport().call<void>("terminal_attach", { id, ...channels(onOutput, onExit) });
}

/** Opens a new window for a tab; `payload` is handed to it once. */
export const windowDetach = (payload: string, title: string) => transport().call<void>("window_detach", { payload, title });

export const windowTake = (token: string) => transport().call<string | null>("window_take", { token });

/** What a shell profile changes about its base shell. */
export interface Launch {
  args: string[];
  cwd: string;
  env: [string, string][];
}

export function openTerminal(
  shellId: string | null,
  launch: Launch | null,
  cols: number,
  rows: number,
  onOutput: (data: Uint8Array) => void,
  onExit: (code: number) => void,
): Promise<OpenedTerminal> {
  const output = transport().stream<ArrayBuffer | number[]>();
  output.onmessage = (msg) =>
    onOutput(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
  const exit = transport().stream<number>();
  exit.onmessage = onExit;
  return transport().call<OpenedTerminal>("open_terminal", {
    shellId,
    launch,
    cols,
    rows,
    onOutput: output,
    onExit: exit,
  });
}

export const writeTerminal = (id: number, data: string) =>
  transport().call<void>("write_terminal", { id, data });

export const resizeTerminal = (id: number, cols: number, rows: number) =>
  transport().call<void>("resize_terminal", { id, cols, rows });

export const closeTerminal = (id: number) => transport().call<void>("close_terminal", { id });

// ---- SSH ----

export type AuthRequest =
  | { kind: "default" }
  | { kind: "agent" }
  | { kind: "keyFile"; path: string; passphrase: string | null; save: boolean }
  | { kind: "password"; password: string; save: boolean };

export interface ConnectRequest {
  host: string;
  port: number | null;
  user: string;
  auth: AuthRequest;
  jump: string | null;
}

export interface HostKeyInfo {
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  openssh: string;
}

export type ConnectFailure =
  | { kind: "unknownHostKey"; key: HostKeyInfo }
  | { kind: "hostKeyChanged"; key: HostKeyInfo; knownHosts: string; line: number }
  | { kind: "hostKeyRevoked"; key: HostKeyInfo; knownHosts: string; line: number }
  | { kind: "needsPassphrase"; path: string; vault: VaultAvailability }
  | { kind: "needsPassword"; vault: VaultAvailability }
  | { kind: "error"; message: string };

export interface OpenedSsh {
  id: number;
  title: string;
  savedToVault: boolean;
}

/** Connects over SSH and opens a remote shell. Rejects with a `ConnectFailure`. */
export function sshConnect(
  request: ConnectRequest,
  cols: number,
  rows: number,
  onOutput: (data: Uint8Array) => void,
  onExit: (code: number) => void,
): Promise<OpenedSsh> {
  const output = transport().stream<ArrayBuffer | number[]>();
  output.onmessage = (msg) =>
    onOutput(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
  const exit = transport().stream<number>();
  exit.onmessage = onExit;
  return transport().call<OpenedSsh>("ssh_connect", { request, cols, rows, onOutput: output, onExit: exit });
}

/** Opens another shell on SSH terminal `terminalId`'s connection (for a split pane). */
export function sshOpenShell(
  terminalId: number,
  cols: number,
  rows: number,
  onOutput: (data: Uint8Array) => void,
  onExit: (code: number) => void,
): Promise<number> {
  const output = transport().stream<ArrayBuffer | number[]>();
  output.onmessage = (msg) =>
    onOutput(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
  const exit = transport().stream<number>();
  exit.onmessage = onExit;
  return transport().call<number>("ssh_open_shell", { terminalId, cols, rows, onOutput: output, onExit: exit });
}

export const sshTrustHost = (key: HostKeyInfo) => transport().call<void>("ssh_trust_host", { key });

// ---- Saved hosts (src-tauri/src/hosts.rs) ----

export type HostAuth = "auto" | "agent" | "key" | "password";

/** A saved host, exactly as stored in hosts.toml. */
export interface Host {
  name: string;
  host: string;
  port?: number;
  user?: string | null;
  folder?: string | null;
  tags?: string[];
  auth?: HostAuth;
  key_file?: string | null;
  jump?: string | null;
  notes?: string | null;
}

export interface HostsView {
  hosts: Host[];
  folders: string[];
  path: string;
}

export const hostsList = () => transport().call<HostsView>("hosts_list");

export const hostSave = (host: Host, previous: string | null) =>
  transport().call<HostsView>("host_save", { host, previous });

export const hostDelete = (name: string) => transport().call<HostsView>("host_delete", { name });

export interface ImportCandidate {
  host: Host;
  status: "new" | "unchanged" | "changed" | "invalid";
  notes: string[];
}

export interface SshConfigScan {
  path: string;
  found: boolean;
  candidates: ImportCandidate[];
  warnings: string[];
}

export const sshConfigScan = () => transport().call<SshConfigScan>("ssh_config_scan");

export interface FileScan {
  format: string;
  candidates: ImportCandidate[];
  skipped: string[];
}

export const hostsParseFile = (fileName: string, bytes: Uint8Array) =>
  transport().call<FileScan>("hosts_parse_file", { fileName, bytes: Array.from(bytes) });

export interface Imported {
  summary: { added: number; updated: number };
  view: HostsView;
}

export const sshConfigImport = (hosts: Host[], folder: string | null) =>
  transport().call<Imported>("ssh_config_import", { hosts, folder });

// ---- Vault (src-tauri/src/vault.rs). Stored secrets never come back to the UI. ----

export type VaultAvailability = "none" | "locked" | "unlocked";
export type SecretKind = "sshPassword" | "keyPassphrase" | "apiKey";

export interface VaultEntry {
  kind: SecretKind;
  target: string;
  /** Seconds since the Unix epoch. */
  updated: number;
}

export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
  path: string;
  entries: VaultEntry[];
  autoLockMinutes: number;
  /** "Unlock automatically on this computer" (the OS keychain). */
  remember: {
    available: boolean;
    /** Such as "macOS Keychain". */
    store: string;
    enabled: boolean;
    problem?: string;
  };
}

export const vaultStatus = () => transport().call<VaultStatus>("vault_status");
export const vaultCreate = (password: string, remember?: boolean) =>
  transport().call<VaultStatus>("vault_create", { password, remember });
export const vaultUnlock = (password: string, remember?: boolean) =>
  transport().call<VaultStatus>("vault_unlock", { password, remember });
export const vaultRemember = (enabled: boolean) => transport().call<VaultStatus>("vault_remember", { enabled });
export const vaultLock = () => transport().call<VaultStatus>("vault_lock");
export const vaultRemove = (kind: SecretKind, target: string) =>
  transport().call<VaultStatus>("vault_remove", { kind, target });
export const vaultChangePassword = (current: string, next: string) =>
  transport().call<VaultStatus>("vault_change_password", { current, new: next });

// ---- Files / SFTP (src-tauri/src/files.rs) ----

export type EntryKind = "file" | "dir" | "symlink" | "other";

export interface FileEntry {
  name: string;
  kind: EntryKind;
  size: number;
  modified: number | null;
  permissions: number | null;
}

export interface Listing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
}

export interface TransferProgress {
  doneBytes: number;
  totalBytes: number;
  filesDone: number;
  filesTotal: number;
  current: string;
  /** Bytes already there from an earlier, stopped copy. */
  resumedBytes: number;
}

export const filesOpen = (terminalId: number) =>
  transport().call<{ id: number; home: string }>("files_open", { terminalId });
export const filesClose = (id: number) => transport().call<void>("files_close", { id });
export const filesList = (id: number, path: string) => transport().call<Listing>("files_list", { id, path });
export const filesMkdir = (id: number, dir: string, name: string) =>
  transport().call<void>("files_mkdir", { id, dir, name });
export const filesRename = (id: number, dir: string, from: string, to: string) =>
  transport().call<void>("files_rename", { id, dir, from, to });
export const filesRemove = (id: number, dir: string, name: string) =>
  transport().call<void>("files_remove", { id, dir, name });
export const localList = (path: string) => transport().call<Listing>("local_list", { path });

export function transfer(
  id: number,
  transferId: number,
  direction: "upload" | "download",
  source: string,
  targetDir: string,
  resume: boolean,
  onProgress: (p: TransferProgress) => void,
): Promise<TransferProgress> {
  const channel = transport().stream<TransferProgress>();
  channel.onmessage = onProgress;
  return transport().call<TransferProgress>("transfer", {
    id,
    transferId,
    direction,
    source,
    targetDir,
    resume,
    onProgress: channel,
  });
}

export const transferCancel = (transferId: number) => transport().call<void>("transfer_cancel", { transferId });
export const transferPause = (transferId: number) => transport().call<void>("transfer_pause", { transferId });

export interface RemoteStat {
  kind: EntryKind;
  size: number;
  modified: number | null;
  permissions: number | null;
  uid: number | null;
  gid: number | null;
  user: string | null;
  group: string | null;
}

export const filesStat = (id: number, path: string) => transport().call<RemoteStat>("files_stat", { id, path });
export const filesSetAttributes = (
  id: number,
  dir: string,
  names: string[],
  change: { mode: number | null; user: string | null; group: string | null; recursive: boolean },
) => transport().call<number>("files_set_attributes", { id, dir, names, ...change });

// ---- Remote edit ----

export type RemoteEditEvent =
  | { state: "saved"; editId: number; at: number; bytes: number }
  | { state: "conflict"; editId: number }
  | { state: "error"; editId: number; message: string };

export const remoteEditOpen = (id: number, remote: string, editor: string) =>
  transport().call<{ editId: number; local: string }>("remote_edit_open", { id, remote, editor });
export const remoteEditPush = (editId: number) => transport().call<RemoteEditEvent>("remote_edit_push", { editId });
export const remoteEditStop = (editId: number) => transport().call<void>("remote_edit_stop", { editId });

// ---- SSH keys ----

export interface KeyView {
  path: string;
  name: string;
  state: "plain" | "encrypted" | "unreadable";
  problem: string | null;
  algorithm: string | null;
  fingerprint: string | null;
  comment: string | null;
  publicLine: string | null;
  inAgent: boolean;
  securityKey: boolean;
}

export interface KeyList {
  dir: string;
  keys: KeyView[];
  agent: "none" | "unreachable" | "running";
  agentOnly: string[];
}

export type KeyKind = "ed25519" | "ecdsa" | "rsa" | "ed25519-sk" | "ecdsa-sk";

export interface SecurityKeyChoices {
  resident: boolean;
  verifyRequired: boolean;
  pin: string | null;
}

export const sshKeysList = () => transport().call<KeyList>("ssh_keys_list");

export const sshKeyGenerate = (
  name: string,
  kind: KeyKind,
  comment: string,
  passphrase: string | null,
  securityKey: SecurityKeyChoices | null = null,
) =>
  transport().call<{ path: string; fingerprint: string; publicLine: string }>("ssh_key_generate", {
    name,
    kind,
    comment,
    passphrase,
    securityKey,
  });

/** Copies the keys stored on the plugged-in security key into ~/.ssh. */
export const sshKeyLoadResident = (pin: string | null) => transport().call<string[]>("ssh_key_load_resident", { pin });

export const sshKeyAddToAgent = (path: string, passphrase: string | null) =>
  transport().call<void>("ssh_key_add_to_agent", { path, passphrase });

export interface KnownHost {
  line: number;
  hosts: string[];
  hashed: boolean;
  marker: string | null;
  algorithm: string;
  fingerprint: string;
  comment: string;
  raw: string;
}

export const knownHostsList = () => transport().call<{ path: string; entries: KnownHost[] }>("known_hosts_list");

export const knownHostsRemove = (line: number, raw: string) => transport().call<void>("known_hosts_remove", { line, raw });

// ---- Packs ----

export interface Snippet {
  id: string;
  title: string;
  command: string;
  description?: string;
  tags?: string[];
}

export interface PackManifest {
  format: number;
  id: string;
  name: string;
  version: string;
  description: string;
  kind: "role-pack" | "snippets";
  roles: string[];
  os: string[];
  permissions: string[];
  contributes: { snippets: Snippet[] };
}

export interface PackView extends PackManifest {
  builtIn: boolean;
  /** The publisher's key (`ed25519:…`) for a signed pack; null when unsigned or built in. */
  publisher: string | null;
}

/** What installing a pack file would do, checked in Rust before anything is written. */
export interface PackInspected {
  manifest: PackManifest;
  /** Who signed it; null when the file is a plain, unsigned manifest. */
  publisher: string | null;
  /** The installed pack it would replace. */
  replaces: { version: string; publisher: string | null; older: boolean } | null;
}

export const packsList = () => transport().call<PackView[]>("packs_list");
export const packInspect = (text: string) => transport().call<PackInspected>("pack_inspect", { text });
export const packInstall = (text: string) => transport().call<PackManifest>("pack_install", { text });
/** setu://install links that arrived from the OS and are waiting for the window. */
export const packLinksTake = () => transport().call<string[]>("pack_links_take");
/** Downloads and checks the signed pack a setu://install link points at. */
export const packFetch = (link: string) => transport().call<{ text: string; source: string; inspected: PackInspected }>("pack_fetch", { link });
export const packRemove = (id: string) => transport().call<void>("pack_remove", { id });

// ---- Workflows (src-tauri/src/workflows.rs, crates/setu-workflow) ----

export type StepKind = "command" | "approval" | "wait";
export type LinkWhen = "success" | "failure" | "always";

export interface WorkflowStep {
  id: string;
  name: string;
  kind: StepKind;
  command?: string;
  /** Saved host names, or `tag:<tag>`. */
  targets?: string[];
  one_at_a_time?: boolean;
  timeout_seconds?: number | null;
  message?: string;
  seconds?: number;
  x: number;
  y: number;
}

export interface WorkflowLink {
  from: string;
  to: string;
  when?: LinkWhen;
}

export interface Workflow {
  version?: number;
  id: string;
  name: string;
  description?: string;
  step: WorkflowStep[];
  link: WorkflowLink[];
}

export interface WorkflowsView {
  workflows: Workflow[];
  broken: { file: string; error: string }[];
  templates: Workflow[];
  dir: string;
}

export type StepState = "pending" | "running" | "waiting" | "succeeded" | "failed" | "skipped" | "cancelled";
export type RunStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface HostRecord {
  host: string;
  state: StepState;
  code?: number;
  output?: string;
  error?: string;
}

export interface StepRecord {
  step: string;
  name: string;
  state: StepState;
  startedMs?: number;
  finishedMs?: number;
  note?: string;
  hosts?: HostRecord[];
}

export interface RunRecord {
  id: string;
  workflow: string;
  workflowName: string;
  status: RunStatus;
  startedMs: number;
  finishedMs?: number;
  steps: StepRecord[];
}

export type RunEvent =
  | { event: "step"; step: string; state: StepState; note?: string }
  | ({ event: "host"; step: string } & HostRecord)
  | { event: "finished"; status: RunStatus };

export const workflowsList = () => transport().call<WorkflowsView>("workflows_list");
export const workflowSave = (workflow: Workflow, previous: string | null) =>
  transport().call<WorkflowsView>("workflow_save", { workflow, previous });
export const workflowDelete = (id: string) => transport().call<WorkflowsView>("workflow_delete", { id });
export const workflowHistory = () => transport().call<RunRecord[]>("workflow_history");
export const workflowHistoryClear = () => transport().call<void>("workflow_history_clear");
export const workflowAnswer = (runId: string, step: string, approve: boolean) =>
  transport().call<void>("workflow_answer", { runId, step, approve });
export const workflowCancel = (runId: string) => transport().call<void>("workflow_cancel", { runId });

/** Starts a saved workflow; progress arrives on `onEvent`. */
export function workflowRun(id: string, onEvent: (e: RunEvent) => void) {
  const channel = transport().stream<RunEvent>();
  channel.onmessage = onEvent;
  return transport().call<{ runId: string; targets: Record<string, string[]> }>("workflow_run", { id, onEvent: channel });
}

// ---- Task board (board.toml) ----

export type BoardColumn = "todo" | "doing" | "done";
export type CardPriority = "low" | "normal" | "high";

export interface BoardCard {
  id: string;
  title: string;
  column: BoardColumn;
  notes?: string;
  hosts?: string[];
  workflow?: string | null;
  priority?: CardPriority;
  due?: string | null;
}

export interface Board {
  version?: number;
  card: BoardCard[];
}

export const boardLoad = () => transport().call<{ board: Board; path: string }>("board_load");
export const boardSave = (board: Board) => transport().call<void>("board_save", { board });

// ---- Work memory ----

export interface MemorySettings {
  recording: boolean;
  retention_days: number;
  ignore: string[];
}

export interface MemoryEntry {
  id: number;
  at: number;
  command: string;
  host?: string;
  session: string;
  masked?: boolean;
}

export interface MemorySnippet {
  id: string;
  title: string;
  command: string;
  created: number;
}

export type SuggestionKind = "snippet" | "workflow" | "fleet";

export interface MemorySuggestion {
  id: string;
  kind: SuggestionKind;
  title: string;
  reason: string;
  commands: string[];
  hosts: string[];
  tag?: string;
  count: number;
  last: number;
}

export interface MemoryView {
  settings: MemorySettings;
  entries: MemoryEntry[];
  total: number;
  snippets: MemorySnippet[];
  suggestions: MemorySuggestion[];
  path: string;
}

export type Recorded = "kept" | "keptMasked" | "off" | "skipped";

export const memoryView = () => transport().call<MemoryView>("memory_view");
export const memoryRecord = (command: string, host: string | null, session: string) =>
  transport().call<Recorded>("memory_record", { command, host, session });
export const memorySettings = (settings: MemorySettings) => transport().call<void>("memory_settings", { settings });
export const memoryDelete = (id: number) => transport().call<void>("memory_delete", { id });
export const memoryClear = (everything: boolean) => transport().call<void>("memory_clear", { everything });
export const memoryDismiss = (id: string) => transport().call<void>("memory_dismiss", { id });
export const memorySnippetSave = (title: string, command: string) =>
  transport().call<MemorySnippet>("memory_snippet_save", { title, command });
export const memorySnippetDelete = (id: string) => transport().call<void>("memory_snippet_delete", { id });
export const memoryWorkflowDraft = (id: string) => transport().call<Workflow>("memory_workflow_draft", { id });
export const memorySummary = () => transport().call<string>("memory_summary");

/** A colour scheme read from another terminal's file (see color_schemes.rs). */
export interface ParsedScheme {
  name: string;
  foreground: string;
  background: string;
  cursor: string | null;
  selection: string | null;
  ansi: string[];
}

export const colorSchemeParse = (fileName: string, bytes: Uint8Array) =>
  transport().call<{ format: string; schemes: ParsedScheme[] }>("color_scheme_parse", { fileName, bytes: Array.from(bytes) });

/** What prompt_detect found for one prompt tool on this computer. */
export interface DetectedPrompt {
  id: string;
  installed: boolean;
  enabled: boolean;
  detail: string | null;
}

export const promptDetect = () => transport().call<DetectedPrompt[]>("prompt_detect");

// ---- Tunnels (src-tauri/src/tunnels.rs, crates/setu-ssh/src/tunnel.rs) ----

export type TunnelKind = "local" | "remote" | "dynamic" | "kubernetes";
export type TunnelPhase = "stopped" | "connecting" | "running" | "reconnecting" | "failed";

export interface TunnelStatus {
  phase: TunnelPhase;
  message?: string;
  listening?: string;
  active: number;
  total: number;
  failed: number;
  reconnects: number;
}

export interface Tunnel {
  /** Empty for a new tunnel. */
  id: string;
  name: string;
  /** The saved host whose login carries it. */
  host: string;
  kind: TunnelKind;
  bindAddress: string;
  bindPort: number;
  targetHost?: string | null;
  targetPort?: number | null;
  autoStart: boolean;
  /** Where a Kubernetes tunnel goes (only that kind has it). */
  kube?: KubeTarget | null;
}

/** A pod or workload a tunnel reaches, and the kubectl on its host that gets there. */
export interface KubeTarget {
  tool: KubeTool;
  context: string;
  namespace: string;
  kind: "Pod" | "Deployment" | "StatefulSet";
  name: string;
  sudo?: boolean;
}

export interface TunnelEntry extends Tunnel {
  status: TunnelStatus;
  /** `-L 5433:127.0.0.1:5432`, as OpenSSH writes it, or the same as a `kubectl port-forward`. */
  summary: string;
  /** Listens on more than loopback. */
  shared: boolean;
}

export interface TunnelsView {
  tunnels: TunnelEntry[];
  path: string;
  problem?: string;
}

export const tunnelsList = () => transport().call<TunnelsView>("tunnels_list");
export const tunnelSave = (tunnel: Tunnel) => transport().call<string>("tunnel_save", { tunnel });
export const tunnelDelete = (id: string) => transport().call<void>("tunnel_delete", { id });
export const tunnelStart = (id: string) => transport().call<void>("tunnel_start", { id });
export const tunnelStop = (id: string) => transport().call<void>("tunnel_stop", { id });

// ---- Network tools (src-tauri/src/nettools.rs, crates/setu-net) ----

export type PortAttempt =
  | { result: "open"; micros: number; address: string }
  | { result: "refused"; address: string }
  | { result: "timedOut" }
  | { result: "failed"; reason: string };

export interface PortSummary {
  sent: number;
  open: number;
  minMs?: number | null;
  avgMs?: number | null;
  maxMs?: number | null;
}

export interface PortReport {
  attempts: PortAttempt[];
  summary: PortSummary;
  /** "this computer" or the saved host it ran through. */
  from: string;
}

export interface LookupReport {
  addresses: string[];
  from: string;
}

export interface PingReport {
  /** What the server printed, as plain text. */
  output: string;
  ok: boolean;
  from: string;
}

/** `through` is a saved host's name; empty or missing means this computer. */
export const netCheckPort = (host: string, port: number, attempts: number, through?: string) =>
  transport().call<PortReport>("net_check_port", { host, port, attempts, through: through || null });
export const netLookup = (name: string, through?: string) =>
  transport().call<LookupReport>("net_lookup", { name, through: through || null });
export const netPing = (host: string, through: string) => transport().call<PingReport>("net_ping", { host, through });
export const netWake = (mac: string, broadcast?: string) =>
  transport().call<void>("net_wake", { mac, broadcast: broadcast || null });

// ---- Monitoring (src-tauri/src/monitor.rs, crates/setu-monitor) ----

export interface DiskUse {
  mount: string;
  totalKb: number;
  usedKb: number;
  percent: number;
}

export type MonitorAlert =
  | { kind: "cpu"; percent: number }
  | { kind: "memory"; percent: number }
  | { kind: "disk"; mount: string; percent: number };

/** A reading over its limit: `secs` so far, `firing` once it has lasted the hold time. */
export type ActiveAlert = MonitorAlert & { secs: number; firing: boolean };

export interface Snapshot {
  cpuPercent?: number | null;
  cpus: number;
  memPercent?: number | null;
  memUsedKb: number;
  memTotalKb: number;
  swapPercent?: number | null;
  load?: [number, number, number] | null;
  uptimeSecs?: number | null;
  netRxPerSec?: number | null;
  netTxPerSec?: number | null;
  disks: DiskUse[];
  alerts: MonitorAlert[];
  /** Each core, 0-100; empty for the first reading. */
  corePercents: number[];
  interfaces: { name: string; rxPerSec?: number | null; txPerSec?: number | null }[];
  diskIo: { device: string; readPerSec?: number | null; writePerSec?: number | null }[];
  /** The busiest processes: CPU like top (100 is one core). */
  processes: { pid: number; command: string; cpuPercent?: number | null; rssKb: number; memPercent?: number | null }[];
  processCount: number;
}

export type MonitorEvent =
  | { kind: "connecting" }
  | { kind: "sample"; snapshot: Snapshot; active: ActiveAlert[] }
  | { kind: "problem"; message: string; stopped: boolean }
  | { kind: "stopped" };

export interface MonitorLimits {
  cpu: number;
  mem: number;
  disk: number;
}

export interface MonitorOptions extends MonitorLimits {
  /** Seconds a reading must stay over a limit before it alerts. */
  hold: number;
  /** Show a desktop notification when an alert starts or clears. */
  notify: boolean;
}

/** Starts watching a saved host; returns an id for monitorStop. */
export function monitorStart(host: string, interval: number, o: MonitorOptions, onEvent: (e: MonitorEvent) => void) {
  const channel = transport().stream<MonitorEvent>();
  channel.onmessage = onEvent;
  return transport().call<string>("monitor_start", { host, interval, cpu: o.cpu, mem: o.mem, disk: o.disk, hold: o.hold, notify: o.notify, onEvent: channel });
}
export const monitorStop = (id: string) => transport().call<void>("monitor_stop", { id });

export interface CertInfo {
  subject: string;
  issuer: string;
  names: string[];
  /** Seconds since 1970. */
  notBefore: number;
  notAfter: number;
  daysLeft: number;
  sha256: string;
}

export interface TlsReport {
  trusted: boolean;
  problem?: string | null;
  protocol: string;
  cipher: string;
  /** Leaf first. */
  chain: CertInfo[];
  /** The name the certificate was checked for. */
  name: string;
  from: string;
}

export const netTls = (host: string, port: number, name?: string, through?: string) =>
  transport().call<TlsReport>("net_tls", { host, port, name: name || null, through: through || null });

// ---- Server management (src-tauri/src/server.rs, crates/setu-server) ----

export interface Service {
  name: string;
  description: string;
  /** loaded, not-found, masked… Empty when only the unit file is installed. */
  load: string;
  /** active, inactive, failed, activating… */
  active: string;
  /** running, exited, dead… */
  sub: string;
  /** enabled, disabled, static, masked… Empty without a unit file. */
  startup: string;
}

export interface ServiceList {
  services: Service[];
  truncated: boolean;
}

export interface ServiceDetails extends Service {
  mainPid: number | null;
  since: string | null;
  memoryBytes: number | null;
  tasks: number | null;
  restarts: number | null;
  path: string | null;
}

export interface ServiceLogs {
  text: string;
  truncated: boolean;
  command: string;
}

export type ServiceAction = "start" | "stop" | "restart" | "reload" | "enable" | "disable";
export type LogLevel = "all" | "warnings" | "errors";

export interface ActionResult {
  command: string;
  ok: boolean;
  code: number | null;
  output: string;
  hint: string | null;
}

export const serverServices = (host: string) => transport().call<ServiceList>("server_services", { host });
export const serverServiceDetails = (host: string, unit: string, sudo: boolean) =>
  transport().call<ServiceDetails>("server_service_details", { host, unit, sudo });
export const serverServiceLogs = (host: string, unit: string, lines: number, level: LogLevel, sudo: boolean) =>
  transport().call<ServiceLogs>("server_service_logs", { host, unit, lines, level, sudo });
/** The exact command a change would run; nothing runs. */
export const serverServiceCommand = (action: ServiceAction, unit: string, sudo: boolean) =>
  transport().call<string>("server_service_command", { action, unit, sudo });
export const serverServiceAction = (host: string, action: ServiceAction, unit: string, sudo: boolean) =>
  transport().call<ActionResult>("server_service_action", { host, action, unit, sudo });
export const serverDisconnect = (host: string) => transport().call<void>("server_disconnect", { host });

export type ContainerRuntime = "docker" | "podman";
export type ContainerAction = "start" | "stop" | "restart";

export interface Container {
  id: string;
  name: string;
  image: string;
  /** running, exited, paused, restarting, created, removing, dead or unknown. */
  state: string;
  /** The runtime's own words, like "Up 2 hours (healthy)". */
  status: string;
  health: "healthy" | "unhealthy" | "starting" | null;
  ports: string;
  created: string;
  /** Its Compose project and service, if it belongs to one. */
  project: string | null;
  service: string | null;
}

export interface ContainerList {
  /** Null when the server has neither Docker nor Podman. */
  runtime: ContainerRuntime | null;
  containers: Container[];
  truncated: boolean;
}

export interface ContainerDetails {
  id: string;
  name: string;
  image: string;
  state: string;
  started: string | null;
  finished: string | null;
  exitCode: number | null;
  oomKilled: boolean;
  restarts: number | null;
  restartPolicy: string | null;
  project: string | null;
  service: string | null;
  networks: string[];
  mounts: string[];
}

export const serverContainers = (host: string, sudo: boolean) => transport().call<ContainerList>("server_containers", { host, sudo });
export const serverContainerDetails = (host: string, runtime: ContainerRuntime, container: string, sudo: boolean) =>
  transport().call<ContainerDetails>("server_container_details", { host, runtime, container, sudo });
/** CPU and memory of one running container. `id` may be the short id. */
export interface ContainerStat {
  id: string;
  cpu: number;
  memUsed: number;
  memLimit: number;
  memPercent: number;
}

export interface ContainerStats {
  stats: ContainerStat[];
  truncated: boolean;
}

/** CPU and memory of every running container, read once. Read-only. */
export const serverContainerStats = (host: string, runtime: ContainerRuntime, sudo: boolean) =>
  transport().call<ContainerStats>("server_container_stats", { host, runtime, sudo });
export type ContainerShell = "sh" | "bash" | "ash";
/** The exact command a container shell would run; nothing runs. */
export const serverContainerShellCommand = (runtime: ContainerRuntime, container: string, shell: ContainerShell, sudo: boolean) =>
  transport().call<string>("server_container_shell_command", { runtime, container, shell, sudo });
/** Opens a shell inside a running container as a terminal session. */
export function serverContainerShell(
  host: string,
  runtime: ContainerRuntime,
  container: string,
  shell: ContainerShell,
  sudo: boolean,
  cols: number,
  rows: number,
  onOutput: (data: Uint8Array) => void,
  onExit: (code: number) => void,
): Promise<number> {
  const output = transport().stream<ArrayBuffer | number[]>();
  output.onmessage = (msg) => onOutput(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
  const exit = transport().stream<number>();
  exit.onmessage = onExit;
  return transport().call<number>("server_container_shell", { host, runtime, container, shell, sudo, cols, rows, onOutput: output, onExit: exit });
}
export const serverContainerLogs = (host: string, runtime: ContainerRuntime, container: string, lines: number, sudo: boolean) =>
  transport().call<ServiceLogs>("server_container_logs", { host, runtime, container, lines, sudo });
/** The exact command a container change would run; nothing runs. */
export const serverContainerCommand = (action: ContainerAction, runtime: ContainerRuntime, container: string, sudo: boolean) =>
  transport().call<string>("server_container_command", { action, runtime, container, sudo });
export const serverContainerAction = (host: string, action: ContainerAction, runtime: ContainerRuntime, container: string, sudo: boolean) =>
  transport().call<ActionResult>("server_container_action", { host, action, runtime, container, sudo });

/** The program that reads the cluster: `kubectl`, or `k3s kubectl`. */
export type KubeTool = "kubectl" | "k3s";

export interface KubeContext {
  name: string;
  cluster: string;
  /** The namespace it starts in, if it names one. */
  namespace: string | null;
}

export interface KubeContexts {
  /** Null when the server has neither kubectl nor k3s. */
  tool: KubeTool | null;
  current: string | null;
  contexts: KubeContext[];
  /** Contexts left out because Setu cannot use their name. */
  skipped: number;
}

export interface KubeList<T> {
  items: T[];
  truncated: boolean;
  /** What could not be read, when the rest could. */
  note: string | null;
}

export interface KubeNamespace {
  name: string;
  phase: string;
}

export type WorkloadKind = "Deployment" | "StatefulSet" | "DaemonSet" | "Job" | "CronJob";

export interface Workload {
  kind: WorkloadKind;
  namespace: string;
  name: string;
  created: string | null;
  wanted: number;
  ready: number;
  updated: number;
  failed: number;
  active: number;
  done: "Complete" | "Failed" | null;
  schedule: string | null;
  suspended: boolean;
  lastRun: string | null;
  ownerKind: string | null;
  ownerName: string | null;
  images: string[];
}

export interface PodContainer {
  name: string;
  image: string;
  kind: "main" | "init" | "sidecar";
  ready: boolean;
  restarts: number;
  state: "running" | "waiting" | "terminated" | "";
  since: string | null;
  exitCode: number | null;
  reason: string | null;
  /** The TCP ports it says it listens on. */
  ports: number[];
}

export interface Pod {
  namespace: string;
  name: string;
  /** In the words `kubectl get pods` uses. */
  status: string;
  ready: number;
  total: number;
  restarts: number;
  node: string | null;
  ip: string | null;
  created: string | null;
  ownerKind: string | null;
  ownerName: string | null;
  containers: PodContainer[];
}

export interface KubeEvent {
  namespace: string;
  warning: boolean;
  /** What it is about, as `Pod/web-1`. */
  object: string;
  count: number;
  last: string | null;
  reason: string;
  message: string;
}

/** Which cluster, read through which saved host. */
export interface KubeScope {
  host: string;
  tool: KubeTool;
  context: string;
  sudo: boolean;
}

// Kubernetes reads. A namespace of null means all of them.
export const serverKubeContexts = (host: string, sudo: boolean) => transport().call<KubeContexts>("server_kube_contexts", { host, sudo });
export const serverKubeNamespaces = (scope: KubeScope) => transport().call<KubeList<KubeNamespace>>("server_kube_namespaces", { ...scope });
export const serverKubeWorkloads = (scope: KubeScope, namespace: string | null) =>
  transport().call<KubeList<Workload>>("server_kube_workloads", { ...scope, namespace });
export const serverKubePods = (scope: KubeScope, namespace: string | null) => transport().call<KubeList<Pod>>("server_kube_pods", { ...scope, namespace });
export const serverKubeEvents = (scope: KubeScope, namespace: string | null, object: string | null) =>
  transport().call<KubeList<KubeEvent>>("server_kube_events", { ...scope, namespace, object });
/** One container's log lines. `note` says why the read stopped early, when it did. */
export interface KubeLogs extends ServiceLogs {
  note: string | null;
}
export const serverKubeLogs = (scope: KubeScope, namespace: string, pod: string, container: string, lines: number, previous: boolean) =>
  transport().call<KubeLogs>("server_kube_logs", { ...scope, namespace, pod, container, lines, previous });

/** A change to one workload or pod. `from` is the number of pods on screen: the scale is refused when it is not that any more. */
export type KubeChange = { action: "restart" } | { action: "scale"; from: number; to: number } | { action: "delete" };
export interface KubeObject {
  kind: WorkloadKind | "Pod";
  namespace: string;
  name: string;
}
const changeArgs = (scope: KubeScope, o: KubeObject, c: KubeChange) => ({
  tool: scope.tool,
  context: scope.context,
  sudo: scope.sudo,
  action: c.action,
  kind: o.kind,
  namespace: o.namespace,
  name: o.name,
  from: c.action === "scale" ? c.from : null,
  to: c.action === "scale" ? c.to : null,
});
/** The exact command a change would run; nothing runs. */
export const serverKubeChangeCommand = (scope: KubeScope, o: KubeObject, c: KubeChange) => transport().call<string>("server_kube_change_command", changeArgs(scope, o, c));
export const serverKubeChange = (scope: KubeScope, o: KubeObject, c: KubeChange) => transport().call<ActionResult>("server_kube_change", { host: scope.host, ...changeArgs(scope, o, c) });
/** The command a Kubernetes tunnel would run on its host; nothing runs. */
export const serverKubeForwardCommand = (target: KubeTarget, port: number) => transport().call<string>("server_kube_forward_command", { target, port });

export type ImageAction = "remove" | "prune-dangling";

export interface Image {
  /** The full id, 64 hex digits. */
  id: string;
  repository: string | null;
  tag: string | null;
  /** The runtime's words, like "187MB". */
  size: string;
  created: string;
  /** Names of the containers (running or not) that use it. */
  usedBy: string[];
  /** Untagged and used by no container. */
  dangling: boolean;
}

export interface ImageList {
  images: Image[];
  truncated: boolean;
}

/** The images on a host and which containers use each. Read-only. */
export const serverImages = (host: string, runtime: ContainerRuntime, sudo: boolean) => transport().call<ImageList>("server_images", { host, runtime, sudo });
/** The exact command an image clean-up would run; nothing runs. */
export const serverImageCommand = (action: ImageAction, runtime: ContainerRuntime, image: string | null, sudo: boolean) =>
  transport().call<string>("server_image_command", { action, runtime, image, sudo });
export const serverImageAction = (host: string, action: ImageAction, runtime: ContainerRuntime, image: string | null, sudo: boolean) =>
  transport().call<ActionResult>("server_image_action", { host, action, runtime, image, sudo });

export interface Process {
  pid: number;
  ppid: number;
  user: string;
  /** Percent of one CPU over its life, as ps counts it. */
  cpu: number;
  mem: number;
  rssKb: number;
  elapsedSecs: number;
  state: string;
  /** The command name only, never its arguments. */
  command: string;
}

export interface ProcessList {
  processes: Process[];
  truncated: boolean;
}

export type ProcessSignal = "term" | "kill";

export interface Filesystem {
  device: string;
  kind: string;
  mount: string;
  totalKb: number;
  usedKb: number;
  availableKb: number;
}

export interface FolderSizes {
  path: string;
  totalKb: number | null;
  folders: { name: string; kb: number }[];
  command: string;
}

export const serverProcesses = (host: string) => transport().call<ProcessList>("server_processes", { host });
/** The exact command that would signal a process; nothing runs. */
export const serverProcessCommand = (signal: ProcessSignal, pid: number, sudo: boolean) =>
  transport().call<string>("server_process_command", { signal, pid, sudo });
export const serverProcessSignal = (host: string, signal: ProcessSignal, pid: number, sudo: boolean) =>
  transport().call<ActionResult>("server_process_signal", { host, signal, pid, sudo });
export const serverDisks = (host: string) => transport().call<Filesystem[]>("server_disks", { host });
export const serverFolderSizes = (host: string, path: string, sudo: boolean) =>
  transport().call<FolderSizes>("server_folder_sizes", { host, path, sudo });

export interface AuthorizedKey {
  /** Line number in the file, from 1. */
  line: number;
  kind: string;
  fingerprint: string;
  comment: string;
  /** Options before the key (from=, command=…), as written. */
  options: string;
  /** The base64 key, which names it when removing. */
  key: string;
}

export interface AuthorizedKeyList {
  path: string;
  keys: AuthorizedKey[];
  /** Lines that are not keys, comments or blank. */
  unreadable: number;
  /** The file does not exist yet. */
  missing: boolean;
}

export interface NewKey {
  kind: string;
  fingerprint: string;
  comment: string;
  line: string;
}

export const serverKeys = (host: string) => transport().call<AuthorizedKeyList>("server_keys", { host });
/** Checks a pasted public key; nothing is sent to the server. */
export const serverKeyCheck = (key: string) => transport().call<NewKey>("server_key_check", { key });
export const serverKeyAdd = (host: string, key: string) => transport().call<AuthorizedKeyList>("server_key_add", { host, key });
export const serverKeyRemove = (host: string, line: number, key: string) => transport().call<AuthorizedKeyList>("server_key_remove", { host, line, key });

// ---- Problems (src-tauri/src/problems.rs) ----

export type Severity = "error" | "warning" | "info";
export type ProblemSource = "check" | "monitor" | "workflow";

/** What can be opened to look into a problem. */
export type ProblemAction =
  | { kind: "service"; host: string; unit: string }
  | { kind: "disk"; host: string }
  | { kind: "monitor"; host: string }
  | { kind: "workflow"; workflow: string; run: string }
  | { kind: "connect"; host: string };

export interface Finding {
  /** Stable from one check to the next, e.g. "unit:web1:nginx.service". */
  id: string;
  severity: Severity;
  source: ProblemSource;
  host?: string;
  title: string;
  detail: string;
  /** When Setu first saw it (ms since 1970). */
  sinceMs?: number;
  action?: ProblemAction;
}

export interface SnoozedFinding extends Finding {
  untilMs: number;
}

export interface ProblemCounts {
  errors: number;
  warnings: number;
  infos: number;
}

export interface ProblemsList {
  findings: Finding[];
  snoozed: SnoozedFinding[];
  counts: ProblemCounts;
  /** Saved hosts checked since Setu started. */
  checked: number;
  /** When the oldest of those checks ran. */
  checkedAtMs?: number;
  checking: boolean;
}

export type CheckEvent =
  | { kind: "started"; total: number }
  | { kind: "host"; host: string; done: number; problems: number; ok: boolean }
  | { kind: "finished" };

export const problemsList = () => transport().call<ProblemsList>("problems_list");

/** Checks the named saved hosts (all of them when empty); resolves when done. */
export function problemsCheck(names: string[], onEvent: (e: CheckEvent) => void) {
  const channel = transport().stream<CheckEvent>();
  channel.onmessage = onEvent;
  return transport().call<void>("problems_check", { names, onEvent: channel });
}

/** Hides a problem for `minutes`; resolves to when it shows again (ms). */
export const problemsSnooze = (id: string, minutes: number) => transport().call<number>("problems_snooze", { id, minutes });
export const problemsUnsnooze = (id: string) => transport().call<void>("problems_unsnooze", { id });

// ---- Assistant (src-tauri/src/assistant.rs) ----

/** The protocol: OpenAI-compatible (OpenAI, Ollama, LM Studio…) or Anthropic. */
export type AssistantKind = "openAi" | "anthropic";

export interface AssistantProvider {
  kind: AssistantKind;
  baseUrl: string;
  model: string;
}

export interface AssistantSettings {
  provider: AssistantProvider | null;
  /** Replace saved host names and IP addresses with [host-1]… before sending. */
  hideHosts: boolean;
}

export interface AssistantStatus {
  settings: AssistantSettings;
  /** A key is saved in the vault for the provider's address. */
  keySaved: boolean;
  /** The provider runs on this computer. */
  local: boolean;
  vault: VaultAvailability;
  /** Where requests go, e.g. https://api.openai.com:443. */
  origin?: string;
}

export type AssistantRole = "user" | "assistant";

export interface AssistantTurn {
  role: AssistantRole;
  text: string;
  /** Terminal output or a selection the question is about. */
  context?: { label: string; text: string } | null;
}

export interface HostAlias {
  placeholder: string;
  real: string;
}

export type CommandRisk = "reads" | "changes" | "destructive";

export interface SuggestedCommand {
  command: string;
  risk: CommandRisk;
  why: string;
  /** Several lines: offered for copying only. */
  multiline: boolean;
}

export interface AssistantPreview {
  turns: { role: AssistantRole; text: string }[];
  system: string;
  masked: number;
  aliases: HostAlias[];
}

export type AskEvent =
  | { kind: "started"; masked: number; aliases: HostAlias[]; origin: string; model: string }
  | { kind: "text"; text: string }
  | { kind: "done"; commands: SuggestedCommand[] };

export const assistantStatus = () => transport().call<AssistantStatus>("assistant_status");
export const assistantSave = (settings: AssistantSettings) => transport().call<AssistantStatus>("assistant_save", { settings });
/** Saves the API key in the vault (null removes it). */
export const assistantSetKey = (key: string | null) => transport().call<AssistantStatus>("assistant_set_key", { key });
/** Exactly what would be sent for these turns. */
export const assistantPreview = (turns: AssistantTurn[]) => transport().call<AssistantPreview>("assistant_preview", { turns });
export const assistantCancel = (id: number) => transport().call<void>("assistant_cancel", { id });
/** Sends a tiny question; resolves to the model's reply. */
export const assistantTest = () => transport().call<string>("assistant_test");

/** Asks the model; the answer streams to `onEvent`. Resolves when it is complete. */
export function assistantAsk(id: number, turns: AssistantTurn[], onEvent: (e: AskEvent) => void) {
  const channel = transport().stream<AskEvent>();
  channel.onmessage = onEvent;
  return transport().call<void>("assistant_ask", { id, turns, onEvent: channel });
}

// ---- Updates (updates.rs) ----------------------------------------------

export type UpdateInstaller = "appImage" | "deb" | "rpm" | "app" | "msi" | "nsis";
export type UpdateSupport = { kind: "ready"; installer: UpdateInstaller } | { kind: "noKey" } | { kind: "notPackaged" };
export interface UpdateStatus {
  version: string;
  channel: "stable";
  support: UpdateSupport;
  /** The manifest address, shown so people know what is contacted. */
  source: string | null;
}
export interface UpdateInfo {
  version: string;
  current: string;
  date: string | null;
  notes: string | null;
}
export interface UpdateInstalled {
  version: string;
  restart: boolean;
  /** Set when the package was saved to Downloads instead of installed. */
  savedTo: string | null;
}
export interface UpdateProgress {
  received: number;
  total: number | null;
}
export const updateStatus = () => transport().call<UpdateStatus>("update_status");
/** Reads the stable channel's manifest; null means up to date. */
export const updateCheck = () => transport().call<UpdateInfo | null>("update_check");
/** Downloads, verifies and installs what the last check found. */
export const updateInstall = () => transport().call<UpdateInstalled>("update_install");
export const updateRestart = () => transport().call<void>("update_restart");
