// Feature flags: switches for features that are new, not tested on every
// system yet, or that change how Setu behaves, so they can ship turned off
// (or be turned off by anyone who hits a problem) without a new release.
//
// Every flag has a stage:
// - experimental: off by default; may change or go away.
// - beta: on by default; still collecting feedback (tested less widely).
// - stable: kept only for one release so people can still turn it off,
//   then the flag is removed and the feature is always on.
//
// Choices are saved in settings.json under "features". See docs/developer/feature-flags.md.

import { settings, updateSettings } from "./settings";

export type FlagStage = "experimental" | "beta" | "stable";

export interface FeatureFlag {
  id: string;
  title: string;
  description: string;
  stage: FlagStage;
  /** Whether it is on for people who never changed it. */
  default: boolean;
  /** The release that added the flag, to know when to retire it. */
  since: string;
}

export const FLAGS = [
  {
    id: "securityKeys",
    title: "YubiKey and FIDO2 security keys",
    description:
      "Make SSH keys on a security key (ed25519-sk, ecdsa-sk) and load keys stored on one, in the Keys view. Needs OpenSSH 8.2 or newer.",
    stage: "beta",
    default: true,
    since: "0.1.0",
  },
  {
    id: "remoteEdit",
    title: "Edit remote files in a local editor",
    description: "The Edit button (F4) in Files: copy a file to a private folder, open it in your editor, and write each save back to the server.",
    stage: "beta",
    default: true,
    since: "0.1.0",
  },
  {
    id: "pasteGuard",
    title: "Ask before pasting several lines",
    description:
      "When the shell does not support bracketed paste, each line break in pasted text runs a command at once. Show the text and ask first.",
    stage: "beta",
    default: true,
    since: "0.1.0",
  },
  {
    id: "workflows",
    title: "Workflows",
    description:
      "The Workflows view: draw steps that run commands on your saved hosts in order or in parallel, with approvals, failure branches and run history.",
    stage: "beta",
    default: true,
    since: "0.1.0",
  },
  {
    id: "workMemory",
    title: "Work memory and automation suggestions",
    description:
      "The Memory tab in Workflows: once you turn remembering on, Setu keeps the commands you run (on this device only, secrets masked) and suggests snippets and workflows for work you repeat. Off here hides it and stops all remembering.",
    stage: "beta",
    default: true,
    since: "0.1.0",
  },
  {
    id: "promptThemes",
    title: "Prompt themes (Powerlevel10k, Starship, Oh My Posh)",
    description:
      "Built-in Nerd Font symbols so prompt icons and Powerline arrows show with any font, Unicode 11 character widths so right-hand prompts line up, and colour schemes imported from other terminals.",
    stage: "beta",
    default: true,
    since: "0.1.0",
  },
  {
    id: "tunnels",
    title: "Tunnels",
    description:
      "The Tunnels view: saved port forwards (ssh -L, -R and a SOCKS proxy like -D) over a saved host's login, with live status and reconnect after a drop. Off here hides the view; tunnels already running keep going until you quit.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
  {
    id: "networkTools",
    title: "Network tools",
    description:
      "The Network view: port check (a TCP ping), DNS lookup, ping and Wake-on-LAN, from this computer or through a saved host. Off here hides the view.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
  {
    id: "monitoring",
    title: "Monitoring",
    description:
      "The Monitoring view: live CPU, memory, network and disk use for Linux hosts, read over SSH with nothing installed, with alerts above the limits you set. Off here hides the view.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
  {
    id: "serverManagement",
    title: "Server management",
    description:
      "The Server view: a saved Linux host's systemd services with their status and logs (start, stop, restart, reload, enable, disable), its processes (stop one) and what fills its disks. Every change shows the exact command and asks first. Off here hides the view.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
  {
    id: "containers",
    title: "Containers",
    description:
      "The Containers tab in the Server view: Docker or Podman containers on a saved host, with their status and logs, and start, stop and restart. Setu uses the docker or podman command already on the server and never reads a container's environment or command line. Off here hides the tab.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
  {
    id: "containerShell",
    title: "Shell inside a container",
    description:
      "An Open shell button on running containers in the Containers tab: a terminal tab running docker exec (or podman exec) with sh, bash or ash inside the container. Setu shows the exact command and asks every time. Experimental, so off until you turn it on, because a shell inside a container is often root there.",
    stage: "experimental",
    default: false,
    since: "0.2.0",
  },
  {
    id: "kubernetes",
    title: "Kubernetes",
    description:
      "The Kubernetes tab in the Server view: workloads, pods, logs and events of the clusters a saved host's kubectl can reach. It only reads, unless Kubernetes changes is on too. Cluster credentials stay on that host, and Secrets and a container's environment are never read. Off here hides the tab.",
    stage: "beta",
    default: true,
    since: "0.3.0",
  },
  {
    id: "kubernetesChanges",
    title: "Kubernetes changes and port-forward",
    description:
      "Buttons in the Kubernetes tab to restart or scale a workload, delete a pod, and forward a pod's port to this computer as a tunnel. Setu shows the exact kubectl command and asks every time. Experimental, so off until you turn it on, because these can stop what a cluster serves.",
    stage: "experimental",
    default: false,
    since: "0.3.0",
  },
  {
    id: "problems",
    title: "Problems",
    description:
      "The Problems view: failed services, full disks, pending restarts and clock drift found by a read-only check of your saved hosts, with Monitoring alerts and failed workflows, in one list you can filter and snooze. Off here hides the view.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
  {
    id: "assistant",
    title: "Assistant (bring your own model)",
    description:
      "The Assistant view: ask about terminal output, errors and commands, answered by a model you choose (Ollama or LM Studio on this computer, or an OpenAI-compatible or Anthropic API with your key). Secrets, private keys and, by default, host names are removed before anything is sent, and you can see exactly what goes. Suggested commands are never run: Insert types them for you to read first. Nothing is sent until you set a model up.",
    stage: "experimental",
    default: false,
    since: "0.2.0",
  },
  {
    id: "packLinks",
    title: "Pack install links (setu://install)",
    description:
      "Let a web page offer a pack with a setu://install link. Setu downloads it over HTTPS, accepts it only if it is signed, and shows who signed it and what it adds before you choose Install. Off: links are refused with a note.",
    stage: "experimental",
    default: false,
    since: "0.2.0",
  },
  {
    id: "updates",
    title: "Updates (stable channel)",
    description:
      "Settings → Updates: check for a new stable release, then download, check its signature and install it when you press Install. Setu checks by itself only if you turn on daily checks there. Off here hides the section and stops daily checks.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
  {
    id: "gettingStarted",
    title: "Get started guide",
    description:
      "A short checklist on the Hosts screen for someone new to Setu: save a host, connect, browse files, forward a port, watch a server, check its services and run a health check. Each step has a button that takes you there and ticks itself when you have done it. Hide it from the guide itself; bring it back from the command palette.",
    stage: "beta",
    default: true,
    since: "0.2.0",
  },
] as const satisfies readonly FeatureFlag[];

export type FlagId = (typeof FLAGS)[number]["id"];

const byId = new Map<string, FeatureFlag>(FLAGS.map((f) => [f.id, f]));

export type Platform = "desktop" | "web";

/**
 * Whether this is the web build (`vite build --mode web`, VITE_SETU_PLATFORM=web)
 * served by a gateway, not the Tauri desktop app. Anything but exactly "web" is desktop.
 */
export function isWeb(): boolean {
  return import.meta.env.VITE_SETU_PLATFORM === "web";
}

export function platform(): Platform {
  return isWeb() ? "web" : "desktop";
}

/** Features that need this computer (its updater, a model on it) and are off on the web whatever was chosen. */
const DESKTOP_ONLY: ReadonlySet<string> = new Set<FlagId>(["assistant", "updates", "packLinks"]);

/** Whether a feature is on: the person's choice, else the flag's default. Desktop-only ones are never on in the web build. */
export function enabled(id: FlagId): boolean {
  if (isWeb() && DESKTOP_ONLY.has(id)) return false;
  const chosen = settings().features[id];
  if (typeof chosen === "boolean") return chosen;
  return byId.get(id)?.default ?? false;
}

/** Turns a feature on or off; `null` goes back to the default. */
export function setEnabled(id: FlagId, on: boolean | null) {
  const features = { ...settings().features };
  if (on === null || on === byId.get(id)?.default) delete features[id];
  else features[id] = on;
  updateSettings({ features });
}

/** Whether the person changed this flag from its default. */
export function isOverridden(id: FlagId): boolean {
  return typeof settings().features[id] === "boolean";
}
