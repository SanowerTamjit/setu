# Kubernetes read-only Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only Kubernetes tab in the Server view, using `kubectl` on a saved host over SSH.

**Architecture:** `setu-server::kubernetes` builds fixed commands and parses untrusted output. Tauri commands look the host up, ask the policy, run and audit. A pure TypeScript model feeds one pane.

**Tech Stack:** Rust, Tauri 2, TypeScript, Vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-kubernetes-read-only-design.md`

## Global Constraints

- Verbs: `get`, `logs`, `config view` only. Resource types: namespaces, deployments, statefulsets, daemonsets, jobs, cronjobs, pods, events.
- Never `-o json`, `-o yaml`, `describe`, `env`, `command`, `args`, `annotations`, secrets, configmaps.
- `--context=NAME` and `--request-timeout=20s` on every cluster command. `sudo -n` only.
- At most 2000 rows, 2 MiB of a list, 512 KiB of logs, 50 to 5000 log lines.

## Review Focus

- A login that may see one namespace only: namespaces refused, the rest still works (Task 1 `forbidden_is_a_note_not_an_empty_list`).
- Some workload types refused, others listed: rows and a note (Task 1, same test).
- A message with a line break and tabs that looks like another row (Task 1 `free_text_cannot_forge_a_row`).
- Output cut at the cap: the first, partial line is dropped and the list says it is incomplete (Task 1 `cut_output_says_so`).
- A slow answer for a context or namespace no longer selected must not be drawn (Task 3, generation counter; checked in the app).

### Task 1: Commands and parsers

**Files:** Create `crates/setu-server/src/kubernetes.rs`; modify `crates/setu-server/src/lib.rs`.

**Produces:** `Tool::{parse, binary}`; `check_context`, `check_namespace`, `check_object` (`&str -> Result<&str, String>`); `Scope::new(tool, context, sudo) -> Result<Scope, String>`; `contexts_command(sudo)`, `namespaces_command(&Scope)`, `workloads_command(&Scope, Option<&str>)`, `pods_command(&Scope, Option<&str>)`, `events_command(&Scope, Option<&str>, Option<&str>)`, `logs_command(&Scope, ns, pod, container, lines, previous)`; `parse_contexts`, `parse_namespaces`, `parse_workloads`, `parse_pods`, `parse_events`, each returning a list with `truncated` and `note`; `shown(&str) -> String`; `explain(&str, sudo) -> Option<String>`.

- [ ] Tests first: names accepted and refused (including `-x`, `a b`, `$(id)`, `a;b`, `a'b`, a line break, 254 characters); exact commands; `only_reads_and_never_secrets` over every command; pod status words; ReplicaSet to Deployment; the Review Focus tests; `explain` for a refused connection, forbidden, expired login, unreadable kubeconfig, sudo password.
- [ ] `cargo test -p setu-server kubernetes` fails, implement, passes. Run each template against a real cluster.
- [ ] Commit `server: read Kubernetes workloads, pods, events and logs with kubectl`.

### Task 2: Policy, audit and Tauri commands

**Files:** Modify `crates/setu-core/src/extend.rs` (`AuditAction::KubernetesRead`, `"kubernetes.read"`), `apps/desktop/src-tauri/src/server.rs`, `src/lib.rs`.

- [ ] Test the stable name, and that a denying policy stops `kube_allowed(&Extensions, &Host, &str) -> Result<(), String>` and records `command.blocked`.
- [ ] Implement the six commands from the spec. Commit `desktop: Kubernetes reads ask the policy and are recorded`.

### Task 3: Model and pane

**Files:** Create `apps/desktop/src/kubernetes-model.ts`, `apps/desktop/src/server-kubernetes.ts`, `apps/desktop/test/kubernetes-model.test.ts`; modify `ipc.ts`, `features.ts`, `server-view.ts`, `styles.css`.

**Produces:** `podState`, `workloadState`, `podsOf(workload, pods, workloads)`, `filterPods`, `filterWorkloads`, `sortEvents`, `ageText`, `startNamespace`, `defaultContainer`, `podFacts`.

- [ ] Tests first for each, then implement; `pnpm --filter @setu/desktop typecheck` and `test` pass. Commit `ui: Kubernetes tab in the Server view`.

### Task 4: Real app, docs, review

- [ ] A real k3s cluster behind a real sshd: every screen, three themes, a one-namespace login, a stopped cluster, no kubectl. Plant canary values in a Secret, ConfigMap, env, args and annotations, and check that none reaches the output of any command.
- [ ] CHANGELOG, user guide, `ipc-commands.md`, `feature-flags.md`, `threat-model.md`, ROADMAP. Code review and security review. Open the PR.
