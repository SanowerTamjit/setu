// What the side navigation lists, in which groups, and how the arrow keys
// move through it. Kept apart from the DOM (nav.ts) so it can be tested.

import type { IconName } from "./icons";

/** Screens that fill the space right of the navigation. */
export type NavView = "terminals" | "hosts" | "workflows" | "tunnels" | "network" | "monitor" | "server" | "problems" | "assistant";

/** Things the navigation opens without changing the screen (a dialog, the palette). */
export type NavAction = "keys" | "snippets" | "vault";

export interface NavItem {
  id: NavView | NavAction;
  label: string;
  icon: IconName;
  /** A screen to show, or a dialog to open. */
  kind: "view" | "action";
  /** The palette command that does the same, for the shortcut in the tooltip. */
  command: string;
}

export interface NavGroup {
  /** The heading over the group; the first group has none. */
  title: string;
  items: NavItem[];
}

/** Which optional screens are turned on (Settings → Features). */
export interface NavFeatures {
  workflows: boolean;
  tunnels: boolean;
  networkTools: boolean;
  monitoring: boolean;
  serverManagement: boolean;
  problems: boolean;
  assistant: boolean;
}

const view = (id: NavView, label: string, icon: IconName, command: string): NavItem => ({ id, label, icon, kind: "view", command });
const action = (id: NavAction, label: string, icon: IconName, command: string): NavItem => ({ id, label, icon, kind: "action", command });

/**
 * The navigation, grouped by what people come to do: get to a server, look
 * after it, use a tool on it, then the things they keep (keys, snippets,
 * secrets). Screens that are turned off are left out, and so is a group
 * that ends up empty.
 */
export function navGroups(on: NavFeatures, platform: "desktop" | "web" = "desktop"): NavGroup[] {
  // The web build has no local keychain, vault, key files or model on this computer.
  const web = platform === "web";
  on = web ? { ...on, assistant: false } : on;
  const groups: NavGroup[] = [
    {
      title: "",
      items: [view("terminals", "Terminals", "terminal", "view.terminals"), view("hosts", "Hosts", "hosts", "view.hosts")],
    },
    {
      title: "Operate",
      items: [
        ...(on.monitoring ? [view("monitor", "Monitoring", "pulse", "view.monitor")] : []),
        ...(on.serverManagement ? [view("server", "Servers", "server", "view.server")] : []),
        ...(on.problems ? [view("problems", "Problems", "problems", "view.problems")] : []),
        ...(on.workflows ? [view("workflows", "Workflows", "workflow", "view.workflows")] : []),
      ],
    },
    {
      title: "Tools",
      items: [
        ...(on.tunnels ? [view("tunnels", "Tunnels", "tunnel", "view.tunnels")] : []),
        ...(on.networkTools ? [view("network", "Network tools", "network", "view.network")] : []),
        ...(on.assistant ? [view("assistant", "Assistant", "assistant", "view.assistant")] : []),
      ],
    },
    {
      title: "Library",
      items: [
        ...(web ? [] : [action("keys", "SSH keys", "key", "keys.open")]),
        action("snippets", "Snippets", "snippet", "snippets.open"),
        ...(web ? [] : [action("vault", "Vault", "vault", "vault.open")]),
      ],
    },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/**
 * Where focus goes from `index` of `count` items for a key, or null when the
 * key does not move it. Up and down wrap around; Home and End jump.
 */
export function nextFocus(index: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** Whether the navigation shows only icons, from what was remembered (null when nothing was). */
export function collapsedFrom(saved: string | null, layout: "classic" | "studio"): boolean {
  if (saved === "collapsed") return true;
  if (saved === "expanded") return false;
  // Studio already has the navigator beside it, so it starts narrow.
  return layout === "studio";
}
