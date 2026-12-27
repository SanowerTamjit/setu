# Kubernetes changes and port-forward (Phase 3 step 4): design

Date: 2026-12-27. Builds on `2026-12-23-kubernetes-read-only-design.md` (the tab, the checked names, the policy question before every command) and on the Tunnels view.

## Why

Step 3 shows which workload is in trouble. The next thing people do is one of four: restart it, scale it, delete a stuck pod, or open its port on their own computer to look. Today they leave Setu and type `kubectl` for that. The owner's standing rule is **security first**: every change shows the exact command, asks, goes through the command policy and is recorded.

## Goals

- **Restart** a Deployment, StatefulSet or DaemonSet (`kubectl rollout restart`).
- **Scale** a Deployment or StatefulSet, refusing when the count changed since it was read.
- **Delete a pod**, never forced, with a plain warning when nothing will make it again.
- **Forward a port** of a pod, Deployment or StatefulSet to this computer, as a tunnel: saved, started, stopped, reconnected and shown in the Tunnels view like the others.

## Non-goals

Undoing a rollout, editing objects, applying files, forced deletes, deleting workloads, Services as a target (the tab does not list them yet), a shell in a pod, sharing a forward with the network.

## Anti-goals

- A change that runs without the exact command having been shown.
- A change to another cluster, namespace or object than the one on screen.
- A `kubectl port-forward` left running on the host after the tunnel stopped.
- A tunnel that goes on carrying connections to a port `kubectl` no longer holds.

## Approaches

| | Approach | Trade-off |
| --- | --- | --- |
| **A (picked)** | `kubectl port-forward --address=127.0.0.1 … :PORT` on the host, inside a PTY, and an SSH local forward to the port it chose | Credentials stay on the host; the cluster's own rules (RBAC `pods/portforward`) apply; reuses the tunnel engine. The port on the host's loopback can be reached by other users of that host while it runs |
| B | An SSH forward straight to the pod's address | Nothing to run, but works only from a cluster node and goes around the cluster's access rules. Rejected |
| C | `kubectl proxy --unix-socket` | No open port, but it exposes the whole cluster API to whatever connects. Rejected |

For the forward's place in the app: a **new kind of saved tunnel** (`kind = "kubernetes"`) instead of a list of its own in the Kubernetes tab. Start and stop, reconnect, connection counts, the access check and the audit record already exist there.

## How

- `setu_server::kubernetes` gains `change_command` (restart, scale, delete) and `forward_command`, built from checked names after `--context`, and readers for what they print. The read commands do not change, except that a pod's container ports (numbers) are read too.
- Tauri: `server_kube_change_command` returns the command to show; `server_kube_change` builds it again from the same inputs, asks the policy (`tool: "kubernetes"`), runs it and records `server.change`.
- `scale` always carries `--current-replicas=N`, the count on screen: if an autoscaler or a colleague changed it, `kubectl` refuses.
- `delete` carries `--wait=false`: a pod may take minutes to stop, and Setu shows it as Terminating.
- A tunnel of kind `kubernetes` stores the tool, context, namespace, object and `Use sudo`; no credential. Its command is built and checked again at every start and every reconnect, and the policy is asked each time.
- **PTY for the forward.** Tried on a real `sshd`: without one, `kubectl` stays behind with its port open after the SSH channel closes; with one it gets a hang-up and ends.
- `kubectl` ends when the pod goes or refuses a connection. The tunnel stops listening at once, then reconnects with the usual growing pause. A forward that lasted under 10 seconds does not reset that pause, so an app polling a wrong port cannot make Setu hammer the cluster.
- UI: buttons on a workload and a pod. Flag `kubernetesChanges`, **experimental, off by default**: with it off the tab says Read-only, as today.

## Threat model

| Risk | How it is closed |
| --- | --- |
| Command injection through a name | The checks of step 3 for every name; kinds and actions are fixed lists; counts and ports are numbers. The same checks run when a saved tunnel starts, so an edited `tunnels.toml` cannot pass anything else |
| The wrong object changed | Context, namespace, kind and name are in the command shown, and the command run is built from the same inputs. The window keeps the scope it asked about and drops the answer if the cluster changed meanwhile |
| A surprise outage | Every change asks, with what it does in plain words: scaling to 0 stops the app, a pod with no owner is gone for good. Never `--force`, never `--all`, no selectors, one object at a time. A test holds that |
| Scaling from an old number | `--current-replicas` |
| A change that timed out but went through | Setu waits longer than `kubectl` retries (120 s) and then says it may still have happened; the audit record says so too |
| The port on the host | `--address=127.0.0.1`, fixed, and a random free port. Other people logged in to that host can reach it while the forward runs, as with `kubectl` in a terminal; the dialog says so |
| Another program taking over that port once `kubectl` ended | The end of `kubectl` stops the tunnel at once, before any reconnect |
| `kubectl` left behind | PTY hang-up, above. If the network drops, the host's `sshd` must notice first (its keep-alive setting) |
| Sharing the port on this computer | A Kubernetes tunnel listens on loopback only; any other address is refused when saved and when loaded |
| A forged "Forwarding from" line | Read only as a whole line, `127.0.0.1` only, and only for the port asked for |
| Untrusted text from the cluster | Errors are cleaned and cut like every other answer; never run, shown as text |
| Going around the organization | Access policy for the login, command policy for `kubectl` at each start and reconnect, `tunnel.open` and `server.change` records with the command and never its output |
| `sudo` | `-n` only, and off unless chosen: with it `kubectl` is root's, often a cluster admin |

Remaining risk: whoever may use the forwarded port on this computer (any program running here) reaches the pod with this person's cluster rights, as with every tunnel.

## Calls made without the owner

- One flag for changes and port-forward, off by default, like the container shell.
- `server.change` and `tunnel.open` rather than new audit names, as the Enterprise roadmap already says.
- A port-forward is saved in Tunnels rather than forgotten when it stops; delete it there.
- An older Setu cannot read a `tunnels.toml` that holds a Kubernetes tunnel. It says so and leaves the file alone.
