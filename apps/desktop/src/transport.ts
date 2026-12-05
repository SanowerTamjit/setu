// The one seam between the UI and the Rust side. Every command goes through
// `transport()`; nothing else imports `@tauri-apps/api`. The desktop app
// uses Tauri's IPC; a web gateway can supply its own transport with
// `setTransport` before the first call.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** A stream of messages pushed from Rust (terminal output, progress). */
export interface Stream<T> {
  onmessage: (m: T) => void;
}

export interface Transport {
  call<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  /** Replaces `new Channel<T>()`. Pass the result in a command's arguments. */
  stream<T>(): Stream<T>;
  /** Subscribes to a named event pushed from Rust. Resolves to the function that stops listening. */
  listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

const tauriTransport: Transport = {
  call: (command, args) => (args === undefined ? invoke(command) : invoke(command, args)),
  // A real Tauri Channel: `invoke` recognises it in the arguments.
  stream: <T>() => new Channel<T>(),
  listen: <T>(event: string, handler: (payload: T) => void) => listen<T>(event, (e) => handler(e.payload)),
};

let current: Transport | null = null;
let replaced = false;

/** Installs another transport. Once, before the first `transport()` call. */
export function setTransport(t: Transport): void {
  if (replaced) throw new Error("setTransport: a transport is already installed");
  if (current) throw new Error("setTransport: too late, the default transport was already in use (call it before first use)");
  current = t;
  replaced = true;
}

export function transport(): Transport {
  if (!current) current = tauriTransport;
  return current;
}
