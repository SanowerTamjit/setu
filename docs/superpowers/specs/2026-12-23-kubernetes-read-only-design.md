# Kubernetes, read-only (Phase 3 step 3): design

Date: 2026-12-23. Builds on the containers steps (`2026-12-03-containers-design.md`, `2026-12-03-containers-more-design.md`).

## Why

People who run Kubernetes answer the same few questions all day: is my app up, which pod is failing, why, and what did it log? The credentials for that usually live on one machine (a control-plane node or a bastion), not on every laptop. Setu already logs in to that machine, so it can answer from there, and the cluster credentials stay where they are.

The owner's standing rule is **security first**: this step reads, never changes, and never reads a Secret.

## Goals

- A **Kubernetes** tab in the Server view, for a saved host that has `kubectl` (or k3s, as `k3s kubectl`).
- Choose the context (a cluster in that host's kubeconfig) and the namespace, or all namespaces.
- **Workloads**: Deployments, StatefulSets, DaemonSets, Jobs and CronJobs with ready / wanted counts, and the pods of the one selected.
- **Pods**: status in the words `kubectl get pods` uses (Running, CrashLoopBackOff, ImagePullBackOff, Init:0/1, Terminating), ready containers, restarts, node, address, and each container's state.
- One container's newest log lines (50 to 5000), or those of the run before it crashed.
- **Events**, warnings first, for the namespace or for the pod selected.
- Works for a login that may see only one namespace.

## Non-goals

Changes and port-forward (step 4), a shell in a pod, nodes, metrics, custom resources, following logs live, YAML or `describe`.

## Anti-goals

- Reading a Secret, a ConfigMap, a container's environment, command or arguments, or any annotation.
- Copying a kubeconfig, token or certificate to this computer, or showing one.
- Text from the window or the cluster reaching a shell as anything but a checked name.
- Showing "no pods" when the truth is "you may not list pods".

## Approaches

| | Approach | Trade-off |
| --- | --- | --- |
| **A (picked)** | Fixed `kubectl get` and `kubectl logs` commands over the kept SSH connection, each with a fixed `go-template` that names the fields shown | Same shape as containers; credentials stay on the host; exact command known before it runs. Bound to what `kubectl` prints |
| B | `kubectl … -o json`, parsed here | Simpler parsing, but a pod's JSON carries its environment, arguments and annotations, so secrets would cross to this computer. Rejected |
| C | Tunnel to the API server and speak its API | Live watches, but needs the cluster's credentials on this computer. Rejected |

A tab, not a new view in the side navigation: it shares the host picker, `Use sudo` and connection of the Server view. It can move out later.

## How

- `crates/setu-server/src/kubernetes.rs` builds every command and reads every answer. `Tool` is `kubectl` or `k3s kubectl`.
- Every command after the first names its context (`--context=NAME`), so a `kubectl config use-context` by someone else on that host cannot move Setu to another cluster between two reads.
- Every command carries `--request-timeout=20s`.
- Free text (images, reasons, messages) is printed by the template with `printf "%q"`, so a line break or tab inside it cannot forge a row or shift a field.
- A pod belongs to a Deployment when its owner is a ReplicaSet called `<name>-<pod-template-hash>`; only that one label is read, by name.
- `apps/desktop/src-tauri/src/server.rs` gets `server_kube_contexts`, `server_kube_namespaces`, `server_kube_workloads`, `server_kube_pods`, `server_kube_events`, `server_kube_logs`. UI: `server-kubernetes.ts` (draws) and `kubernetes-model.ts` (logic, no DOM). Flag `kubernetes`, beta.
- Starting namespace: the context's own, else all namespaces, else (when the login may not list namespaces) `default` with a box to type one.

## Policy and audit

Reads of services and containers ask the access policy only. A cluster is bigger than the host it is reached from, so here each command that talks to a cluster also asks the **command policy** first (`CommandOrigin::Server { tool: "kubernetes" }`); a refusal is recorded as `command.blocked`. Two reads are recorded, as a new audit action `kubernetes.read` with the command, never its output: **opening a cluster** (the namespace list) and **reading a container's logs**. Refreshing a list is not recorded, to keep the trail readable. The open-source build allows all and records nothing, as before.

## Threat model

| Risk | How it is closed |
| --- | --- |
| Secrets read by accident | Resource types are a fixed list without Secrets and ConfigMaps. No `-o json`, `-o yaml` or `describe`. Templates name fields; none names `env`, `envFrom`, `command`, `args`, `annotations` or a whole label map. `config view` prints only context, cluster and namespace names. A test holds all of this |
| Command injection through a name | Names are checked in Rust: namespaces as DNS labels, pods and containers as DNS names, contexts as `[A-Za-z0-9._:/@-]` starting with a letter or digit, at most 253. Never a leading `-`, a space, a quote or a shell character. A context whose name does not pass is listed as skipped, never used |
| A hostile cluster or pod | Output is untrusted: escapes, control characters and bidirectional overrides are dropped, fields cut, 2000 rows and 2 MiB at most, shown as text |
| A forged row | `%q` quoting, a fixed field count, checked names. Rows that do not fit are not shown |
| "Nothing here" when access was refused | Error lines are kept apart from rows and shown as a note beside whatever could be read |
| Wrong cluster | `--context` on every command, and the context always on screen |
| Changing anything | Only the verbs `get`, `logs` and `config view` exist in the module; a test holds that |
| `sudo` | `-n` only, and off unless chosen. With it `kubectl` uses root's kubeconfig, often a cluster admin: the docs say so |

Remaining risks: application logs and event messages can hold secrets their authors printed. They are shown to the person who asked and never stored or put in the audit trail. A kubeconfig may name a credential helper (such as `aws eks get-token`); `kubectl` runs it on the host, as it would for that person in a terminal.

## Calls made without the owner

Tab rather than a new view; `kubernetes` on by default as beta like `containers` (it only reads); policy asked for reads; the two reads recorded; no automatic refresh.

## Changed after review

- Owner references are free text to the API server (a real one accepted a kind with a line break in it), so a pod could forge rows for other namespaces. They are now quoted, and only the controlling owner is read.
- A read whose command did not end well is an error, or a note beside the rows it got; before, a dropped connection could look like "no pods".
- A log read that stops half-way keeps its lines and says why, without quoting the application.
- `kubectl` retries a silent cluster for longer than Setu waits, so the timeout message names the cluster, not the host.
- The tab remembers the **Use sudo** it read with, and reads again when it changed: root's kubeconfig can use the same name for another cluster.
- Pods that have been starting for more than two minutes count as problems.
