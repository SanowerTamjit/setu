//! The Kubernetes tab of the Server view, through the `kubectl` on a saved
//! host. `setu_server::kubernetes` builds every command from
//! checked names and reads the answers; the window never sends command text.
//!
//! A cluster is bigger than the host it is reached from, so every command
//! that talks to one asks the build's command policy first, although it
//! only reads. Opening a cluster (its namespace list) and reading a
//! container's logs are recorded in the audit trail (`kubernetes.read`, the
//! command, never its output).
//!
//! A change (restart, scale, delete a pod) is two steps, like the other
//! server changes: `server_kube_change_command` returns the exact command
//! to show, and once the person agrees `server_kube_change` builds it again
//! from the same inputs, asks the policy, runs it and records
//! `server.change`. A port-forward is a saved tunnel; `tunnels` runs it.

use crate::hosts::Hosts;
use crate::server::{saved_host, target, too_slow, ServerSessions, ACTION_TIMEOUT, READ_TIMEOUT};
use crate::vault::VaultState;
use setu_core::extend::{
    AuditAction, AuditEvent, AuditOutcome, CommandCheck, CommandOrigin, Extensions, PolicyDecision,
};
use setu_hosts::tunnels::KubeTarget;
use setu_hosts::Host;
use setu_server::kubernetes::{
    self as kube, Change, Contexts, KubeEvent, KubeList, KubeLogs, Namespace, Object, Pod, Scope,
    Tool, Workload,
};
use setu_server::services::{ActionResult, MAX_ACTION_OUTPUT};
use std::future::Future;
use tauri::State;

/// Asks the command policy about a command. A refusal is recorded by
/// [`Extensions::check_command`].
pub(crate) fn allowed(extensions: &Extensions, host: &str, command: &str) -> Result<(), String> {
    match extensions.check_command(&CommandCheck {
        host,
        command: kube::policy_text(command),
        origin: CommandOrigin::Server { tool: "kubernetes" },
    }) {
        PolicyDecision::Allow => Ok(()),
        PolicyDecision::Deny { reason } => Err(format!(
            "Your organization's policy does not allow this: {reason}"
        )),
    }
}

/// The record of a read: the command as shown, never what it printed.
fn record(host: &Host, command: &str, ok: bool) -> AuditEvent {
    AuditEvent {
        action: AuditAction::KubernetesRead,
        outcome: if ok {
            AuditOutcome::Succeeded
        } else {
            AuditOutcome::Failed
        },
        target: target(host),
        detail: kube::shown(command),
    }
}

/// kubectl keeps trying a cluster that does not answer for longer than Setu
/// waits. The host did answer, so the message names the cluster.
fn cluster_silent(host: &str, error: String) -> String {
    if error == too_slow(host) {
        format!(
            "The cluster did not answer kubectl on {host} within {} seconds. It may be stopped, or {host} may have no route to it.",
            READ_TIMEOUT.as_secs()
        )
    } else {
        error
    }
}

/// Runs one read, after the policy allowed it.
async fn read(
    sessions: &ServerSessions,
    host: &Host,
    vault: &VaultState,
    extensions: &Extensions,
    command: &str,
    max: usize,
) -> Result<(String, Option<u32>), String> {
    allowed(extensions, &host.name, command)?;
    sessions
        .run(host, vault, extensions, command, max, READ_TIMEOUT)
        .await
        .map_err(|e| cluster_silent(&host.name, e))
}

/// The clusters the host's `kubectl` knows, by context name. Reads the
/// names in its kubeconfig and contacts no cluster.
#[tauri::command]
pub async fn server_kube_contexts(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    sudo: bool,
) -> Result<Contexts, String> {
    let host = saved_host(&hosts, &host)?;
    let (out, code) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &kube::contexts_command(sudo),
            kube::MAX_LIST_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    kube::parse_contexts(&out, code, sudo)
}

/// A cluster's namespaces. The first read of a cluster, so it is recorded.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_kube_namespaces(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    tool: String,
    context: String,
    sudo: bool,
) -> Result<KubeList<Namespace>, String> {
    let host = saved_host(&hosts, &host)?;
    let command = kube::namespaces_command(&Scope::new(Tool::parse(&tool)?, &context, sudo)?);
    allowed(&extensions, &host.name, &command)?;
    let found = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            kube::MAX_LIST_OUTPUT,
            READ_TIMEOUT,
        )
        .await
        .map_err(|e| cluster_silent(&host.name, e))
        .and_then(|(out, code)| kube::parse_namespaces(&out, code, sudo));
    // A note means the cluster refused the list, or it broke off.
    let whole = found.as_ref().is_ok_and(|l| l.note.is_none());
    extensions.audit(record(&host, &command, whole));
    found
}

/// Deployments, StatefulSets, DaemonSets, Jobs and CronJobs in a namespace,
/// or in all of them.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_kube_workloads(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    tool: String,
    context: String,
    namespace: Option<String>,
    sudo: bool,
) -> Result<KubeList<Workload>, String> {
    let host = saved_host(&hosts, &host)?;
    let scope = Scope::new(Tool::parse(&tool)?, &context, sudo)?;
    let command = kube::workloads_command(&scope, namespace.as_deref())?;
    let max = kube::MAX_LIST_OUTPUT;
    let (out, code) = read(&sessions, &host, &vault, &extensions, &command, max).await?;
    kube::parse_workloads(&out, code, sudo)
}

/// Pods in a namespace, or in all of them, with their containers' states.
/// Their environment, commands and annotations are never read.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_kube_pods(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    tool: String,
    context: String,
    namespace: Option<String>,
    sudo: bool,
) -> Result<KubeList<Pod>, String> {
    let host = saved_host(&hosts, &host)?;
    let scope = Scope::new(Tool::parse(&tool)?, &context, sudo)?;
    let command = kube::pods_command(&scope, namespace.as_deref())?;
    let max = kube::MAX_LIST_OUTPUT;
    let (out, code) = read(&sessions, &host, &vault, &extensions, &command, max).await?;
    kube::parse_pods(&out, code, sudo)
}

/// Events in a namespace (or all), or only those about `object`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_kube_events(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    tool: String,
    context: String,
    namespace: Option<String>,
    object: Option<String>,
    sudo: bool,
) -> Result<KubeList<KubeEvent>, String> {
    let host = saved_host(&hosts, &host)?;
    let scope = Scope::new(Tool::parse(&tool)?, &context, sudo)?;
    let command = kube::events_command(&scope, namespace.as_deref(), object.as_deref())?;
    let max = kube::MAX_LIST_OUTPUT;
    let (out, code) = read(&sessions, &host, &vault, &extensions, &command, max).await?;
    kube::parse_events(&out, code, sudo)
}

/// One container's newest log lines, or those of the run before its last
/// restart. Recorded, since logs hold an application's own data.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_kube_logs(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    tool: String,
    context: String,
    namespace: String,
    pod: String,
    container: String,
    lines: u32,
    previous: bool,
    sudo: bool,
) -> Result<KubeLogs, String> {
    let host = saved_host(&hosts, &host)?;
    let scope = Scope::new(Tool::parse(&tool)?, &context, sudo)?;
    let command = kube::logs_command(&scope, &namespace, &pod, &container, lines, previous)?;
    allowed(&extensions, &host.name, &command)?;
    let found = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            setu_server::containers::MAX_LOG_OUTPUT * 2,
            READ_TIMEOUT,
        )
        .await
        .map_err(|e| cluster_silent(&host.name, e))
        .and_then(|(out, code)| kube::parse_logs(&out, code, &command, sudo));
    extensions.audit(record(&host, &command, found.is_ok()));
    found
}

/// Asks the policy, then runs an approved change (`run`, not started before)
/// and records how it ended.
async fn change(
    host: &Host,
    extensions: &Extensions,
    command: &str,
    sudo: bool,
    run: impl Future<Output = Result<(String, Option<u32>), String>>,
) -> Result<ActionResult, String> {
    allowed(extensions, &host.name, command)?;
    let answer = run.await;
    let silent = matches!(&answer, Err(e) if *e == too_slow(&host.name));
    let result = answer
        .map(|(out, code)| kube::change_result(command, &out, code, sudo))
        .map_err(|e| {
            if silent {
                format!(
                    "The cluster did not answer kubectl on {} within {} seconds. The change may still have gone through: read again before you try once more.",
                    host.name,
                    ACTION_TIMEOUT.as_secs()
                )
            } else {
                e
            }
        });
    let mut detail = kube::shown(command);
    if silent || result.as_ref().is_ok_and(kube::may_have_happened) {
        detail.push_str(" (no answer: it may still have gone through)");
    }
    extensions.audit(AuditEvent {
        action: AuditAction::ServerChange,
        outcome: if result.as_ref().is_ok_and(|r| r.ok) {
            AuditOutcome::Succeeded
        } else {
            AuditOutcome::Failed
        },
        target: target(host),
        detail,
    });
    result
}

/// The exact command a change would run, for the window to show before
/// asking. Nothing is run. `from` and `to` are for `scale`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn server_kube_change_command(
    tool: String,
    context: String,
    sudo: bool,
    action: String,
    kind: String,
    namespace: String,
    name: String,
    from: Option<u32>,
    to: Option<u32>,
) -> Result<String, String> {
    let scope = Scope::new(Tool::parse(&tool)?, &context, sudo)?;
    let object = Object::new(&kind, &namespace, &name)?;
    kube::change_command(&scope, &object, Change::parse(&action, from, to)?)
        .map(|c| kube::shown(&c))
}

/// Makes a change the person agreed to, with the command built again here
/// exactly as `server_kube_change_command` showed it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_kube_change(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    tool: String,
    context: String,
    sudo: bool,
    action: String,
    kind: String,
    namespace: String,
    name: String,
    from: Option<u32>,
    to: Option<u32>,
) -> Result<ActionResult, String> {
    let host = saved_host(&hosts, &host)?;
    let scope = Scope::new(Tool::parse(&tool)?, &context, sudo)?;
    let object = Object::new(&kind, &namespace, &name)?;
    let command = kube::change_command(&scope, &object, Change::parse(&action, from, to)?)?;
    let run = sessions.run(
        &host,
        &vault,
        &extensions,
        &command,
        MAX_ACTION_OUTPUT * 2,
        ACTION_TIMEOUT,
    );
    change(&host, &extensions, &command, sudo, run).await
}

/// The `kubectl port-forward` a Kubernetes tunnel runs on its host, built
/// from checked names each time: `tunnels.toml` can be edited by hand.
pub(crate) fn tunnel_command(target: &KubeTarget, port: u16) -> Result<String, String> {
    let scope = Scope::new(Tool::parse(&target.tool)?, &target.context, target.sudo)?;
    let object = Object::new(&target.kind, &target.namespace, &target.name)?;
    kube::forward_command(&scope, &object, port)
}

/// The same command, for the window to show before the tunnel is made.
#[tauri::command]
pub fn server_kube_forward_command(target: KubeTarget, port: u16) -> Result<String, String> {
    tunnel_command(&target, port).map(|c| kube::shown(&c))
}

#[cfg(test)]
mod tests {
    use super::*;
    use setu_core::extend::{AuditSink, CommandPolicy};
    use std::sync::{Arc, Mutex};

    #[derive(Debug, Default)]
    struct Trail(Mutex<Vec<AuditEvent>>);
    impl AuditSink for Trail {
        fn record(&self, event: &AuditEvent) {
            self.0.lock().expect("lock").push(event.clone());
        }
    }

    /// Refuses logs, and remembers what it was asked about.
    #[derive(Debug, Default)]
    struct NoLogs(Mutex<Vec<String>>);
    impl CommandPolicy for NoLogs {
        fn check(&self, c: &CommandCheck<'_>) -> PolicyDecision {
            assert_eq!(c.origin, CommandOrigin::Server { tool: "kubernetes" });
            self.0.lock().expect("lock").push(c.command.to_string());
            if c.command.contains(" logs ") {
                PolicyDecision::Deny {
                    reason: "rule `no-logs`".into(),
                }
            } else {
                PolicyDecision::Allow
            }
        }
    }

    fn scope() -> Scope {
        Scope::new(Tool::Kubectl, "prod", false).expect("scope")
    }

    #[test]
    fn a_refused_read_is_an_error_and_recorded() {
        let trail = Arc::new(Trail::default());
        let policy = Arc::new(NoLogs::default());
        let ext = Extensions::default()
            .with_audit(trail.clone())
            .with_policy(policy.clone());
        let pods = kube::pods_command(&scope(), Some("shop")).expect("command");
        let logs =
            kube::logs_command(&scope(), "shop", "web-1", "web", 50, false).expect("command");
        assert_eq!(allowed(&ext, "bastion", &pods), Ok(()));
        let e = allowed(&ext, "bastion", &logs).expect_err("refused");
        assert!(e.contains("rule `no-logs`"), "{e}");
        let trail = trail.0.lock().expect("lock");
        assert_eq!(trail.len(), 1);
        assert_eq!(trail[0].action, AuditAction::CommandBlocked);
        assert_eq!(trail[0].detail, "server kubernetes: rule `no-logs`");
        // The policy sees the kubectl command itself, so one pattern fits.
        let asked = policy.0.lock().expect("lock");
        assert!(asked
            .iter()
            .all(|c| c.starts_with("kubectl --context=prod ") && !c.contains("2>&1")));
    }

    #[test]
    fn a_silent_cluster_is_not_blamed_on_the_host() {
        let e = cluster_silent("bastion", too_slow("bastion"));
        assert!(e.starts_with("The cluster did not answer"), "{e}");
        assert_eq!(cluster_silent("bastion", "no route".into()), "no route");
    }

    #[test]
    fn a_record_names_the_command_and_nothing_it_printed() {
        let mut host = Host::new("bastion", "10.0.0.5");
        host.user = Some("ops".into());
        let command = kube::namespaces_command(&scope());
        let r = record(&host, &command, true);
        assert_eq!(r.action.as_str(), "kubernetes.read");
        assert_eq!(r.outcome, AuditOutcome::Succeeded);
        assert_eq!(r.target, "ops@10.0.0.5:22");
        assert_eq!(
            r.detail,
            "kubectl --context=prod --request-timeout=20s get namespaces"
        );
        assert_eq!(record(&host, &command, false).outcome, AuditOutcome::Failed);
    }

    fn restart() -> String {
        let web = Object::new("Deployment", "shop", "web").expect("object");
        kube::change_command(&scope(), &web, Change::Restart).expect("command")
    }

    /// Refuses everything.
    #[derive(Debug)]
    struct No;
    impl CommandPolicy for No {
        fn check(&self, _: &CommandCheck<'_>) -> PolicyDecision {
            PolicyDecision::Deny {
                reason: "rule `freeze`".into(),
            }
        }
    }

    #[tokio::test]
    async fn a_refused_change_never_runs() {
        let trail = Arc::new(Trail::default());
        let ext = Extensions::default()
            .with_audit(trail.clone())
            .with_policy(Arc::new(No));
        let host = Host::new("bastion", "10.0.0.5");
        let run = async { panic!("a refused change must not run") };
        let e = change(&host, &ext, &restart(), false, run)
            .await
            .expect_err("refused");
        assert!(e.contains("rule `freeze`"), "{e}");
        let trail = trail.0.lock().expect("lock");
        assert_eq!(trail.len(), 1);
        assert_eq!(trail[0].action, AuditAction::CommandBlocked);
    }

    #[tokio::test]
    async fn a_change_is_recorded_with_how_it_ended() {
        let trail = Arc::new(Trail::default());
        let ext = Extensions::default().with_audit(trail.clone());
        let host = Host::new("bastion", "10.0.0.5");
        let answer = |out: &str, code| {
            let out = out.to_string();
            async move { Ok((out, Some(code))) }
        };
        let r = change(
            &host,
            &ext,
            &restart(),
            false,
            answer("deployment.apps/web restarted\n", 0),
        )
        .await
        .expect("ran");
        assert!(r.ok);
        let r = change(&host, &ext, &restart(), false, answer("error: no\n", 1))
            .await
            .expect("ran");
        assert!(!r.ok);
        let silent = async { Err(too_slow("bastion")) };
        let e = change(&host, &ext, &restart(), false, silent)
            .await
            .expect_err("silent");
        assert!(e.contains("may still have gone through"), "{e}");
        // The connection dropped before the exit code came.
        let cut = async { Ok((String::new(), None)) };
        let r = change(&host, &ext, &restart(), false, cut)
            .await
            .expect("cut");
        assert!(!r.ok);
        let trail = trail.0.lock().expect("lock");
        let said: Vec<_> = trail
            .iter()
            .map(|e| (e.action.as_str(), e.outcome, e.detail.as_str()))
            .collect();
        let command =
            "kubectl --context=prod --request-timeout=20s rollout restart --namespace=shop deployment/web";
        assert_eq!(
            said,
            [
                ("server.change", AuditOutcome::Succeeded, command),
                ("server.change", AuditOutcome::Failed, command),
                (
                    "server.change",
                    AuditOutcome::Failed,
                    format!("{command} (no answer: it may still have gone through)").as_str()
                ),
                (
                    "server.change",
                    AuditOutcome::Failed,
                    format!("{command} (no answer: it may still have gone through)").as_str()
                ),
            ]
        );
    }

    #[test]
    fn a_saved_forward_is_checked_again_when_it_starts() {
        let mut target = KubeTarget {
            tool: "kubectl".into(),
            context: "prod".into(),
            namespace: "shop".into(),
            kind: "Pod".into(),
            name: "web-1".into(),
            sudo: true,
        };
        let command = tunnel_command(&target, 80).expect("command");
        assert!(kube::shown(&command).starts_with("sudo -n kubectl --context=prod "));
        assert!(command.contains(" --address=127.0.0.1 "));
        target.name = "Web_1".into();
        assert!(tunnel_command(&target, 80).is_err());
    }
}
