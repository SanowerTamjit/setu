// What the SSH dialog says when a server's key is refused: changed (maybe a
// reinstall, maybe an attack) or revoked (someone revoked it on purpose with
// a @revoked line). Kept out of DOM code so it can be tested.

import type { HostKeyInfo } from "./ipc";

export interface HostKeyRefusal {
  kind: "hostKeyChanged" | "hostKeyRevoked";
  key: HostKeyInfo;
  knownHosts: string;
  line: number;
}

export interface HostKeyWarning {
  title: string;
  body: string;
  fingerprint: string;
  advice: string;
}

export function hostKeyWarning(f: HostKeyRefusal): HostKeyWarning {
  const where = `${f.knownHosts} (line ${f.line})`;
  const fingerprint = `${f.key.algorithm}  ${f.key.fingerprint}`;
  if (f.kind === "hostKeyRevoked") {
    return {
      title: "This server's host key is revoked",
      body: `The key for ${f.key.host}:${f.key.port}, or the authority that signed it, is marked as revoked in ${where}. A key is revoked on purpose, for example after it leaked.`,
      fingerprint,
      advice: "Setu will not connect to a server with a revoked key. Ask whoever manages the server for its new key.",
    };
  }
  return {
    title: "Warning: the host key has changed",
    body: `The key for ${f.key.host}:${f.key.port} is different from the one saved in ${where}. Someone could be intercepting the connection, or the server was reinstalled.`,
    fingerprint: `now: ${fingerprint}`,
    advice: "Setu will not connect. If the change is expected, remove that line from known_hosts and try again.",
  };
}

/** The tooltip of the Known hosts Forget button for a line with `marker`. */
export function forgetTitle(marker: string | null): string {
  if (marker === "@revoked") {
    return "Remove this revocation: the key it lists could then be trusted again. Only do this if the key was revoked by mistake";
  }
  return "Remove this line; the next connection will ask you to check the key again";
}
