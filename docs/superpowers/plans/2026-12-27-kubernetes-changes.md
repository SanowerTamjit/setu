# Kubernetes changes and port-forward Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Restart, scale, delete a pod and forward a port from the Kubernetes tab, each shown and asked first.

**Architecture:** `setu-server::kubernetes` builds the commands. Changes go through the policy and audit like containers. A port-forward is a new kind of saved tunnel whose supervisor also runs `kubectl` in a PTY.

**Spec:** `docs/superpowers/specs/2026-12-27-kubernetes-changes-design.md`

## Global Constraints

- Verbs added: `rollout restart`, `scale`, `delete`, `port-forward`. Never `--force`, `--all`, a selector or `--grace-period`.
- `--context=NAME` first, `sudo -n` only, `--address=127.0.0.1` only. At most 1000 replicas.
- No new dependency. Flag `kubernetesChanges`, off by default.

## Review Focus

- A forward whose `kubectl` ended must not keep its local port open (Task 3).
- A saved tunnel with a hostile name, context or address (Tasks 1 and 2).
- A scale from a stale count (Task 1; in the app, Task 5).
- A change finishing after the person moved to another host or cluster (Task 4).

### Task 1: Commands and readers (`crates/setu-server/src/kubernetes.rs`)

- [ ] Tests: exact commands; refused names, kinds, counts, ports; `changes_are_never_forced_or_wide`; `forwarded_port` reads only a true line; `change_result` and `forward_problem` explain; container ports in a pod row.
- [ ] Implement. Commit `server: build kubectl restart, scale, delete and port-forward`.

### Task 2: Saved tunnel kind (`crates/setu-hosts/src/tunnels.rs`)

- [ ] Tests: round trip; refused without a target, with a network address, with odd names, with a destination host; other kinds refuse `kube`; the summary.
- [ ] Implement. Commit `hosts: a saved tunnel can be a Kubernetes port-forward`.

### Task 3: Tauri (`kubernetes.rs`, `tunnels.rs`)

- [ ] Tests: a refused change is not run and is recorded; a refused forward gives up; a short-lived forward keeps its growing pause.
- [ ] Implement. Commit `desktop: Kubernetes changes and port-forward tunnels`.

### Task 4: UI

- [ ] Tests for the model: which actions fit, confirmation words, scale input, suggested ports, tunnel form for the new kind.
- [ ] Pane, dialogs, Tunnels view, flag. Commit `ui: change workloads and forward ports from the Kubernetes tab`.

### Task 5: Real app, docs, review

- [ ] Real k3s and sshd: each change, a stale scale, a login that may only read, a forward carrying a page, a deleted pod, a refused port, nothing left on the host after Stop and after Setu is killed. Screenshots.
- [ ] CHANGELOG, user guide, `ipc-commands.md`, `feature-flags.md`, `threat-model.md`, ROADMAP, README, website. Code review and security review. Open the PR.
