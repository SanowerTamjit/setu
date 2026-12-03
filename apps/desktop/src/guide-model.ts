// The Get started guide: a short checklist on the Hosts screen that walks a
// new person through the main jobs (save a host, connect, files, a tunnel,
// monitoring, services, a health check). Plain data and logic, no DOM, so it
// can be tested; guide-card.ts draws it.

export type GuideStepId = "host" | "connect" | "files" | "tunnel" | "monitor" | "server" | "problems";

export interface GuideStep {
  id: GuideStepId;
  title: string;
  /** One sentence: what it is and why you would want it. */
  detail: string;
  /** The button that takes you there. `{host}` is replaced by a host's name. */
  action: string;
  /** The feature flag the step needs; the step is left out while it is off. */
  flag?: string;
  /** The step only makes sense once a host is saved. */
  needsHost: boolean;
}

export const GUIDE_STEPS: readonly GuideStep[] = [
  {
    id: "host",
    title: "Save a host",
    detail: "Add a server you use, or import them from your SSH config, PuTTY, MobaXterm, Termius or Ansible.",
    action: "Add a host",
    needsHost: false,
  },
  {
    id: "connect",
    title: "Connect to it",
    detail: "Open a terminal on the server. The first time, Setu shows the server's key and asks before it trusts it.",
    action: "Connect to {host}",
    needsHost: true,
  },
  {
    id: "files",
    title: "Browse its files",
    detail: "Copy files to and from the server (SFTP), side by side with this computer.",
    action: "Files on {host}",
    needsHost: true,
  },
  {
    id: "tunnel",
    title: "Forward a port",
    detail: "Reach a database or web page that only listens on the server, from this computer, like ssh -L.",
    action: "Open Tunnels",
    flag: "tunnels",
    needsHost: true,
  },
  {
    id: "monitor",
    title: "Watch CPU, memory and disk",
    detail: "Live use of a Linux server, read over SSH with nothing installed on it.",
    action: "Watch {host}",
    flag: "monitoring",
    needsHost: true,
  },
  {
    id: "server",
    title: "Check its services",
    detail: "See systemd services and their logs. Every change shows the exact command and asks first.",
    action: "Services on {host}",
    flag: "serverManagement",
    needsHost: true,
  },
  {
    id: "problems",
    title: "Run a health check",
    detail: "A read-only check of your hosts for full disks, failed services, pending reboots and clock drift.",
    action: "Check my hosts",
    flag: "problems",
    needsHost: true,
  },
];

const IDS = new Set<string>(GUIDE_STEPS.map((s) => s.id));

export function isGuideStep(id: unknown): id is GuideStepId {
  return typeof id === "string" && IDS.has(id);
}

/** The steps whose feature is turned on. */
export function guideSteps(isEnabled: (flag: string) => boolean): GuideStep[] {
  return GUIDE_STEPS.filter((s) => !s.flag || isEnabled(s.flag));
}

/** The steps done, as saved in settings.json: known ids only, each once. */
export function cleanDone(raw: unknown): GuideStepId[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isGuideStep))];
}

/** Adds a step to the list of those done; the same list when it is already there. */
export function withDone(done: readonly GuideStepId[], id: GuideStepId): GuideStepId[] {
  return done.includes(id) ? [...done] : [...done, id];
}

export interface GuideItem {
  step: GuideStep;
  done: boolean;
  /** Can be started now (a host is saved, if the step needs one). */
  ready: boolean;
  /** The button's text with the host's name filled in. */
  action: string;
}

export interface GuideState {
  items: GuideItem[];
  doneCount: number;
  total: number;
  complete: boolean;
  /** The first step not done yet: the one to point at. */
  next: GuideStepId | null;
}

/**
 * Where the person is. A saved host counts for "Save a host" even when it
 * came from before the guide existed (an import, a hosts file from Git).
 */
export function guideState(steps: readonly GuideStep[], done: readonly GuideStepId[], host: string | null): GuideState {
  const items = steps.map((step): GuideItem => {
    const isDone = done.includes(step.id) || (step.id === "host" && host !== null);
    return {
      step,
      done: isDone,
      ready: !step.needsHost || host !== null,
      action: step.action.replace("{host}", host ?? "a host"),
    };
  });
  const doneCount = items.filter((i) => i.done).length;
  return {
    items,
    doneCount,
    total: items.length,
    complete: items.length > 0 && doneCount === items.length,
    next: items.find((i) => !i.done)?.step.id ?? null,
  };
}

/** "2 of 7 done". */
export function progressWords(state: GuideState): string {
  return state.complete ? "All done" : `${state.doneCount} of ${state.total} done`;
}

/** The host the buttons use: the one connected most recently, else the first by name. */
export function guideHost(names: readonly string[], recent: string | null): string | null {
  if (recent && names.includes(recent)) return recent;
  return [...names].sort((a, b) => a.localeCompare(b))[0] ?? null;
}
