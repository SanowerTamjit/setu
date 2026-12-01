// Words for packs and their publishers, kept out of DOM code so they can be
// tested. The checks themselves (signature, pinning) are done in Rust.

import type { PackInspected } from "./ipc";

/** A short form of a publisher key to show in a badge: `ed25519:AbCd…WxYz`. */
export function shortKey(key: string): string {
  const b64 = key.startsWith("ed25519:") ? key.slice(8) : key;
  return b64.length <= 12 ? `ed25519:${b64}` : `ed25519:${b64.slice(0, 6)}…${b64.slice(-4)}`;
}

/** Where a linked pack comes from, for a heading: the server name, or the whole address if it does not parse. */
export function sourcePlace(source: string): string {
  try {
    return new URL(source).host || source;
  } catch {
    return source;
  }
}

export interface InstallNotes {
  /** The install button's label. */
  action: string;
  /** One line on who it is from. */
  source: string;
  /** Warnings to read before installing, if any. */
  warnings: string[];
}

export function installNotes(i: PackInspected): InstallNotes {
  const warnings: string[] = [];
  const r = i.replaces;
  if (!i.publisher) {
    warnings.push("This pack is not signed, so Setu cannot tell who made it or whether it was changed. Install it only if you trust where the file came from.");
  }
  if (r?.older) {
    warnings.push(`This is an older version than the one installed (${r.version}).`);
  }
  if (r && !r.publisher && i.publisher) {
    warnings.push("The installed copy is not signed. From now on, only packs signed by this publisher can replace it.");
  }
  const source = i.publisher
    ? r?.publisher
      ? "Signed by the same publisher as the installed version."
      : "This is the first signed copy of this pack here. Setu will only accept later versions signed with the same key."
    : "Unsigned.";
  return {
    action: r ? `Replace version ${r.version}` : "Install",
    source,
    warnings,
  };
}
