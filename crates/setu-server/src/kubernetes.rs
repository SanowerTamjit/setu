//! Kubernetes: the clusters a server's `kubectl` knows, their workloads,
//! pods and events, one container's newest log lines, a few changes to one
//! object at a time, and a port-forward to one.
//!
//! Everything goes through the `kubectl` (or `k3s kubectl`) already on the
//! server, so the cluster's credentials never leave it. Reads use only the
//! verbs `get`, `logs` and `config view`, over a fixed list of resource
//! types that leaves out Secrets and ConfigMaps. Changes are
//! `rollout restart`, `scale` and `delete` of one pod ([`change_command`]):
//! never forced, never by selector. [`forward_command`] listens on the
//! server's loopback only. Each `get` has a
//! fixed `go-template` naming the fields Setu shows: a container's
//! environment, command and arguments, and every annotation, are **never**
//! read, because they often hold passwords.
//!
//! Names from the window are checked ([`check_context`],
//! [`check_namespace`], [`check_object`]) and hold no character a shell
//! treats specially. Every cluster command names its context, so somebody
//! switching the current context on the server cannot move Setu to another
//! cluster between two reads. Free text from the cluster is printed quoted
//! (`printf "%q"`), so a line break inside it cannot pass for a new row.

use crate::containers::{sudo, LOG_LINES, MAX_LOG_OUTPUT};
use crate::services::{ActionResult, MAX_ACTION_OUTPUT};
use crate::{field, plain_text, tail};
use serde::Serialize;

/// Output kept from a list.
pub const MAX_LIST_OUTPUT: usize = 2 * 1024 * 1024;
/// Most rows in a list.
pub const MAX_ROWS: usize = 2000;
/// Most containers kept for one pod.
const MAX_POD_CONTAINERS: usize = 100;
/// Most ports kept for one container.
const MAX_PORTS: usize = 20;
/// Most pods Setu scales to: a typing slip should not ask for more.
pub const MAX_REPLICAS: u32 = 1000;
const MAX_NAME: usize = 253;
const MAX_IMAGE: usize = 300;
const MAX_REASON: usize = 100;
const MAX_MESSAGE: usize = 1000;
/// Text kept that was not a row (errors), in bytes.
const MAX_OTHER: usize = 4096;

const PREFIX: &str = "export LC_ALL=C; ";
const TEMPLATE_FLAG: &str = " -o go-template='";

/// The current context, then each context's name, cluster and namespace.
/// Users, servers and certificates are not named.
const CONTEXTS: &str = r#"{{$t:="\t"}}current{{$t}}{{with index . "current-context"}}{{printf "%q" .}}{{end}}{{"\n"}}{{range .contexts}}X{{$t}}{{printf "%q" .name}}{{$t}}{{with .context.cluster}}{{printf "%q" .}}{{end}}{{$t}}{{with .context.namespace}}{{printf "%q" .}}{{end}}{{"\n"}}{{end}}"#;

const NAMESPACES: &str = r#"{{$t:="\t"}}{{range .items}}N{{$t}}{{.metadata.name}}{{$t}}{{.status.phase}}{{"\n"}}{{end}}"#;

/// One row a workload. The kinds keep their counts under different names;
/// a field a kind does not have is left empty.
const WORKLOADS: &str = concat!(
    r#"{{$t:="\t"}}{{range .items}}W{{$t}}{{.kind}}{{$t}}{{.metadata.namespace}}{{$t}}{{.metadata.name}}{{$t}}{{.metadata.creationTimestamp}}"#,
    r#"{{$t}}{{with .spec.replicas}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .status.readyReplicas}}{{.}}{{end}}{{with .status.succeeded}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .status.updatedReplicas}}{{.}}{{end}}{{with .status.updatedNumberScheduled}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .status.desiredNumberScheduled}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .status.numberReady}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .spec.completions}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .spec.schedule}}{{printf "%q" .}}{{end}}"#,
    r#"{{$t}}{{with .spec.suspend}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .status.failed}}{{.}}{{end}}"#,
    r#"{{$t}}{{range .metadata.ownerReferences}}{{if .controller}}{{printf "%q/%q" .kind .name}}{{end}}{{end}}"#,
    r#"{{$t}}{{if .spec.schedule}}{{with .status.active}}{{len .}}{{end}}{{else}}{{with .status.active}}{{.}}{{end}}{{end}}"#,
    r#"{{$t}}{{if eq .kind "Job"}}{{range .status.conditions}}{{if eq .status "True"}}{{if eq .type "Complete" "Failed"}}{{.type}}{{end}}{{end}}{{end}}{{end}}"#,
    r#"{{$t}}{{with .status.lastScheduleTime}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .spec.template}}{{range .spec.containers}}{{printf "%q" .image}} {{end}}{{end}}{{with .spec.jobTemplate}}{{range .spec.template.spec.containers}}{{printf "%q" .image}} {{end}}{{end}}"#,
    r#"{{"\n"}}{{end}}"#
);
const WORKLOAD_FIELDS: usize = 19;

/// One container's status: ready, restarts, started, state, since, exit
/// code, reason.
macro_rules! container_status {
    () => {
        r#"C{{$t}}{{.name}}{{$t}}{{.ready}}{{$t}}{{.restartCount}}{{$t}}{{if .started}}started{{end}}{{$t}}{{if .state.running}}running{{$t}}{{.state.running.startedAt}}{{$t}}{{$t}}{{else if .state.terminated}}{{with .state.terminated}}terminated{{$t}}{{with .finishedAt}}{{.}}{{end}}{{$t}}{{.exitCode}}{{$t}}{{with .reason}}{{printf "%q" .}}{{end}}{{end}}{{else if .state.waiting}}waiting{{$t}}{{$t}}{{$t}}{{with .state.waiting.reason}}{{printf "%q" .}}{{end}}{{else}}{{$t}}{{$t}}{{$t}}{{end}}{{"\n"}}"#
    };
}

/// A `P` row for each pod, then an `S` row for each container it should
/// have (its name, image and port numbers only) and a `C` row for each one with a status.
const PODS: &str = concat!(
    r#"{{$t:="\t"}}{{range .items}}P{{$t}}{{.metadata.namespace}}{{$t}}{{.metadata.name}}{{$t}}{{.status.phase}}"#,
    r#"{{$t}}{{with .metadata.deletionTimestamp}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .spec.nodeName}}{{.}}{{end}}"#,
    r#"{{$t}}{{with .status.podIP}}{{.}}{{end}}"#,
    r#"{{$t}}{{.metadata.creationTimestamp}}"#,
    r#"{{$t}}{{range .metadata.ownerReferences}}{{if .controller}}{{printf "%q/%q" .kind .name}}{{end}}{{end}}"#,
    r#"{{$t}}{{with .metadata.labels}}{{with index . "pod-template-hash"}}{{.}}{{end}}{{end}}"#,
    r#"{{$t}}{{range .status.conditions}}{{if eq .type "Initialized"}}{{if eq .status "True"}}yes{{end}}{{end}}{{end}}"#,
    r#"{{$t}}{{with .status.reason}}{{printf "%q" .}}{{end}}{{"\n"}}"#,
    r#"{{range .spec.initContainers}}{{$k:="init"}}{{with .restartPolicy}}{{if eq . "Always"}}{{$k = "sidecar"}}{{end}}{{end}}S{{$t}}{{$k}}{{$t}}{{.name}}{{$t}}{{printf "%q" .image}}{{$t}}{{range .ports}}{{.containerPort}}/{{.protocol}} {{end}}{{"\n"}}{{end}}"#,
    r#"{{range .spec.containers}}S{{$t}}main{{$t}}{{.name}}{{$t}}{{printf "%q" .image}}{{$t}}{{range .ports}}{{.containerPort}}/{{.protocol}} {{end}}{{"\n"}}{{end}}"#,
    r#"{{range .status.initContainerStatuses}}"#,
    container_status!(),
    r#"{{end}}{{range .status.containerStatuses}}"#,
    container_status!(),
    r#"{{end}}{{end}}"#
);

const EVENTS: &str = concat!(
    r#"{{$t:="\t"}}{{range .items}}E{{$t}}{{.metadata.namespace}}"#,
    r#"{{$t}}{{with .type}}{{printf "%q" .}}{{end}}"#,
    r#"{{$t}}{{with .involvedObject.kind}}{{printf "%q" .}}{{end}}"#,
    r#"{{$t}}{{with .involvedObject.name}}{{printf "%q" .}}{{end}}"#,
    r#"{{$t}}{{if .series}}{{.series.count}}{{else}}{{with .count}}{{.}}{{end}}{{end}}"#,
    r#"{{$t}}{{if .series}}{{.series.lastObservedTime}}{{else if .lastTimestamp}}{{.lastTimestamp}}{{else if .eventTime}}{{.eventTime}}{{else}}{{.metadata.creationTimestamp}}{{end}}"#,
    r#"{{$t}}{{with .reason}}{{printf "%q" .}}{{end}}"#,
    r#"{{$t}}{{with .message}}{{printf "%q" .}}{{end}}{{"\n"}}{{end}}"#
);

/// The program that talks to the cluster.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    Kubectl,
    /// k3s carries its own: `k3s kubectl`.
    K3s,
}

impl Tool {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "kubectl" => Ok(Tool::Kubectl),
            "k3s" => Ok(Tool::K3s),
            _ => Err(format!(
                "{:?} is not a Kubernetes tool Setu knows",
                field(s, 20)
            )),
        }
    }

    /// The name the window uses.
    pub fn id(self) -> &'static str {
        match self {
            Tool::Kubectl => "kubectl",
            Tool::K3s => "k3s",
        }
    }

    /// The program run on the server.
    pub fn binary(self) -> &'static str {
        match self {
            Tool::Kubectl => "kubectl",
            Tool::K3s => "k3s kubectl",
        }
    }
}

fn checked<'a>(name: &'a str, what: &str, ok: bool) -> Result<&'a str, String> {
    if ok {
        Ok(name)
    } else {
        Err(format!("{:?} is not a {what}", field(name, 80)))
    }
}

/// Lower-case letters, digits and `extra`, starting and ending with a
/// letter or digit, as Kubernetes itself requires.
fn dns_name(s: &str, max: usize, extra: &[char]) -> bool {
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    !s.is_empty()
        && s.len() <= max
        && s.starts_with(plain)
        && s.ends_with(plain)
        && s.chars().all(|c| plain(c) || extra.contains(&c))
}

/// Checks a namespace (a DNS label).
pub fn check_namespace(s: &str) -> Result<&str, String> {
    checked(s, "namespace name", dns_name(s, 63, &['-']))
}

/// Checks the name of a pod, a container or a workload (a DNS name).
pub fn check_object(s: &str) -> Result<&str, String> {
    checked(s, "Kubernetes name", dns_name(s, MAX_NAME, &['-', '.']))
}

/// Checks a kubeconfig context. People choose these, and cloud tools use
/// `:`, `/`, `@` and `_` in them; none of the characters allowed means
/// anything to a shell.
pub fn check_context(s: &str) -> Result<&str, String> {
    let ok = s.len() <= MAX_NAME
        && s.starts_with(|c: char| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '@' | '-'));
    checked(s, "context name Setu can use", ok)
}

/// Which cluster, through which program: the start of every command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scope {
    tool: Tool,
    context: String,
    sudo: bool,
}

impl Scope {
    pub fn new(tool: Tool, context: &str, use_sudo: bool) -> Result<Self, String> {
        Ok(Self {
            tool,
            context: check_context(context)?.to_string(),
            sudo: use_sudo,
        })
    }

    fn command(&self, rest: &str) -> String {
        format!(
            "{PREFIX}{}{} --context={} --request-timeout=20s {rest} 2>&1",
            sudo(self.sudo),
            self.tool.binary(),
            self.context
        )
    }

    fn get(&self, what: &str, namespace: &str, template: &str) -> String {
        self.command(&format!("get {what}{namespace}{TEMPLATE_FLAG}{template}'"))
    }
}

fn namespace_flag(namespace: Option<&str>) -> Result<String, String> {
    Ok(match namespace {
        Some(n) => format!(" --namespace={}", check_namespace(n)?),
        None => " --all-namespaces".into(),
    })
}

/// Finds `kubectl` (else `k3s`) and lists the contexts it knows. Reads the
/// kubeconfig's names only and does not contact a cluster.
pub fn contexts_command(use_sudo: bool) -> String {
    let view = |tool: Tool| {
        format!(
            "echo \"@@tool {}\"; {}{} config view{TEMPLATE_FLAG}{CONTEXTS}' 2>&1",
            tool.id(),
            sudo(use_sudo),
            tool.binary()
        )
    };
    format!(
        "{PREFIX}if command -v kubectl >/dev/null 2>&1; then {}; \
elif command -v k3s >/dev/null 2>&1; then {}; else echo @@none; fi",
        view(Tool::Kubectl),
        view(Tool::K3s)
    )
}

pub fn namespaces_command(scope: &Scope) -> String {
    scope.get("namespaces", "", NAMESPACES)
}

/// `namespace` none means all of them.
pub fn workloads_command(scope: &Scope, namespace: Option<&str>) -> Result<String, String> {
    Ok(scope.get(
        "deployments,statefulsets,daemonsets,jobs,cronjobs",
        &namespace_flag(namespace)?,
        WORKLOADS,
    ))
}

pub fn pods_command(scope: &Scope, namespace: Option<&str>) -> Result<String, String> {
    Ok(scope.get("pods", &namespace_flag(namespace)?, PODS))
}

/// Events, all of them or those about one object.
pub fn events_command(
    scope: &Scope,
    namespace: Option<&str>,
    object: Option<&str>,
) -> Result<String, String> {
    let mut filter = namespace_flag(namespace)?;
    if let Some(o) = object {
        filter.push_str(" --field-selector=involvedObject.name=");
        filter.push_str(check_object(o)?);
    }
    Ok(scope.get("events", &filter, EVENTS))
}

/// One container's newest log lines, or with `previous` those of the run
/// before its last restart. `lines` is clamped.
pub fn logs_command(
    scope: &Scope,
    namespace: &str,
    pod: &str,
    container: &str,
    lines: u32,
    previous: bool,
) -> Result<String, String> {
    Ok(scope.command(&format!(
        "logs --namespace={} --container={} --tail={} --timestamps{} {}",
        check_namespace(namespace)?,
        check_object(container)?,
        lines.clamp(LOG_LINES.0, LOG_LINES.1),
        if previous { " --previous" } else { "" },
        check_object(pod)?
    )))
}

/// What a change or a port-forward is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Deployment,
    StatefulSet,
    DaemonSet,
    Pod,
}

/// One object of a cluster, by kind, namespace and checked name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Object {
    kind: Kind,
    namespace: String,
    name: String,
}

impl Object {
    /// `kind` as the cluster writes it, like `StatefulSet`.
    pub fn new(kind: &str, namespace: &str, name: &str) -> Result<Self, String> {
        Ok(Self {
            kind: match kind {
                "Deployment" => Kind::Deployment,
                "StatefulSet" => Kind::StatefulSet,
                "DaemonSet" => Kind::DaemonSet,
                "Pod" => Kind::Pod,
                _ => return Err(format!("Setu cannot change a {:?}", field(kind, 40))),
            },
            namespace: check_namespace(namespace)?.to_string(),
            name: check_object(name)?.to_string(),
        })
    }

    /// `--namespace=shop` and `deployment/web`.
    fn words(&self) -> (String, String) {
        let kind = match self.kind {
            Kind::Deployment => "deployment",
            Kind::StatefulSet => "statefulset",
            Kind::DaemonSet => "daemonset",
            Kind::Pod => "pod",
        };
        (
            format!("--namespace={}", self.namespace),
            format!("{kind}/{}", self.name),
        )
    }
}

/// A change to one object.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    /// Replaces a workload's pods, a few at a time.
    Restart,
    /// `from` is the count the person saw: kubectl refuses when it is not
    /// the count any more.
    Scale { from: u32, to: u32 },
    /// Deletes a pod, giving it its usual time to stop.
    Delete,
}

impl Change {
    pub fn parse(action: &str, from: Option<u32>, to: Option<u32>) -> Result<Self, String> {
        match (action, from, to) {
            ("restart", None, None) => Ok(Change::Restart),
            ("delete", None, None) => Ok(Change::Delete),
            ("scale", Some(from), Some(to)) if from == to => {
                Err(format!("It is already set to {to}."))
            }
            ("scale", Some(_), Some(to)) if to > MAX_REPLICAS => {
                Err(format!("Setu scales to {MAX_REPLICAS} pods at most."))
            }
            ("scale", Some(from), Some(to)) => Ok(Change::Scale { from, to }),
            _ => Err(format!(
                "{:?} is not a change Setu can make",
                field(action, 20)
            )),
        }
    }
}

/// The command for a change, or why it does not fit the object.
pub fn change_command(scope: &Scope, object: &Object, change: Change) -> Result<String, String> {
    let (namespace, target) = object.words();
    let verb = match (change, object.kind) {
        (Change::Restart, Kind::Deployment | Kind::StatefulSet | Kind::DaemonSet) => {
            format!("rollout restart {namespace}")
        }
        (Change::Scale { from, to }, Kind::Deployment | Kind::StatefulSet) => {
            format!("scale {namespace} --current-replicas={from} --replicas={to}")
        }
        // Without waiting: a pod may take minutes to stop.
        (Change::Delete, Kind::Pod) => format!("delete {namespace} --wait=false"),
        _ => return Err(format!("Setu cannot do that to {target}")),
    };
    Ok(scope.command(&format!("{verb} {target}")))
}

/// Forwards `port` of a pod (or of one pod of a workload) to a free port on
/// the server's loopback, until the command ends. Run it in a PTY: without
/// one it stays behind when the connection closes.
pub fn forward_command(scope: &Scope, object: &Object, port: u16) -> Result<String, String> {
    let (namespace, target) = object.words();
    if object.kind == Kind::DaemonSet {
        return Err("Pick one pod of a DaemonSet to forward to: each runs on its own node.".into());
    }
    if port == 0 {
        return Err("The pod's port must be from 1 to 65535.".into());
    }
    Ok(scope.command(&format!(
        "port-forward --address=127.0.0.1 --pod-running-timeout=20s {namespace} {target} :{port}"
    )))
}

/// The port on the server's loopback that kubectl forwards to the pod's
/// `port`, once it said so in a whole line.
pub fn forwarded_port(output: &str, port: u16) -> Option<u16> {
    output
        .split_inclusive('\n')
        .filter(|l| l.ends_with('\n'))
        .find_map(|l| {
            let (from, to) = l
                .trim_end()
                .strip_prefix("Forwarding from 127.0.0.1:")?
                .split_once(" -> ")?;
            let from = from.parse::<u16>().ok()?;
            (from != 0 && to == port.to_string()).then_some(from)
        })
}

/// Builds the result of a change from what the server sent back.
pub fn change_result(
    command: &str,
    output: &str,
    code: Option<u32>,
    use_sudo: bool,
) -> ActionResult {
    let (output, _) = tail(plain_text(output).trim(), MAX_ACTION_OUTPUT);
    let ok = code == Some(0);
    let hint = if ok {
        None
    } else if no_answer(&output, code) {
        Some("The answer never came. The change may still have gone through: read again before you try once more.".into())
    } else if output.contains("Expected replicas to be ") {
        Some("The number of pods changed since it was read (an autoscaler, or somebody else). Nothing was scaled: read again and start from the new number.".into())
    } else if is_forbidden(&output) {
        let what = refused(&output);
        Some(if what.is_empty() {
            "This cluster login may not change that.".into()
        } else {
            format!(
                "This cluster login may not change that ({}).",
                what.join(", ")
            )
        })
    } else {
        explain(&output, use_sudo)
    };
    ActionResult {
        command: shown(command),
        ok,
        code,
        output,
        hint,
    }
}

/// Whether a failed change may have been made all the same: the connection
/// to the server, or kubectl's to the cluster, ended before the answer.
pub fn may_have_happened(r: &ActionResult) -> bool {
    !r.ok && no_answer(&r.output, r.code)
}

fn no_answer(output: &str, code: Option<u32>) -> bool {
    let lower = output.to_ascii_lowercase();
    code.is_none()
        || [
            "(timeout)",
            "client.timeout exceeded",
            "deadline exceeded",
            "unexpected eof",
            "connection reset",
        ]
        .iter()
        .any(|w| lower.contains(w))
}

/// Why a port-forward ended or did not start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForwardProblem {
    pub message: String,
    /// Trying again will not help until somebody changes something.
    pub lasting: bool,
}

/// Reads why [`forward_command`] ended from what it printed.
pub fn forward_problem(output: &str, port: u16, use_sudo: bool) -> ForwardProblem {
    let temporary = |message: String| ForwardProblem {
        message,
        lasting: false,
    };
    let lower = output.to_ascii_lowercase();
    if lower.contains("error occurred forwarding") || lower.contains("lost connection to pod") {
        return temporary(if lower.contains("connection refused") {
            format!("Nothing in the pod listens on port {port}")
        } else {
            "The connection to the pod was lost: it stopped or was replaced".into()
        });
    }
    if lower.contains("pod is not running") {
        return temporary("The pod is not running".into());
    }
    if lower.contains("timed out waiting") {
        return temporary("No pod of it was running within 20 seconds".into());
    }
    if is_forbidden(output) {
        return ForwardProblem {
            message: "This cluster login may not forward ports here.".into(),
            lasting: true,
        };
    }
    let said: String = output
        .lines()
        .filter(|l| !is_noise(l) && !l.starts_with("Forwarding from "))
        .collect::<Vec<_>>()
        .join(" ");
    let known = explain(output, use_sudo);
    // Only what is known to need somebody lasts: a cluster that restarts says
    // many things, and the tunnel gives up by itself in the end.
    let lasting = known
        .as_ref()
        .is_some_and(|m| !m.contains("could not reach the cluster"));
    let message = known.unwrap_or_else(|| {
        if said.trim().is_empty() {
            "kubectl port-forward ended without saying why".into()
        } else {
            format!("kubectl port-forward ended: {}", field(&said, 300))
        }
    });
    ForwardProblem { message, lasting }
}

/// The command without the environment prefix and `2>&1`: what the command
/// policy decides on.
pub fn policy_text(command: &str) -> &str {
    let c = command.strip_prefix(PREFIX).unwrap_or(command);
    c.strip_suffix(" 2>&1").unwrap_or(c)
}

/// The command as shown and recorded: the template that picks the fields
/// is left out.
pub fn shown(command: &str) -> String {
    let c = policy_text(command);
    c.split_once(TEMPLATE_FLAG)
        .map_or(c, |(c, _)| c)
        .to_string()
}

/// A list from the cluster.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KubeList<T> {
    pub items: Vec<T>,
    /// There is more than Setu lists.
    pub truncated: bool,
    /// What could not be read, when the rest could.
    pub note: Option<String>,
}

/// The rows (split at tabs) of `output` whose first field is in `tags`, and
/// the other lines. A line cut at the output cap is left out.
fn rows<'a>(output: &'a str, tags: &[&str]) -> (Vec<Vec<&'a str>>, String, bool) {
    let cut = output.len() >= MAX_LIST_OUTPUT;
    let mut found = Vec::new();
    let mut other = String::new();
    for line in output.lines().skip(usize::from(cut)) {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() > 1 && tags.contains(&parts[0]) {
            found.push(parts);
        } else if other.len() + line.len() < MAX_OTHER && !is_noise(line) {
            other.push_str(line);
            other.push('\n');
        }
    }
    (found, other, cut)
}

/// Blank lines, server warnings, and kubectl's own debug log
/// (`E1223 17:39:54.195347 …`) or k3s's (`time="…" level=warning …`), which
/// repeat the error that follows them.
fn is_noise(line: &str) -> bool {
    let b = line.as_bytes();
    let klog = b.len() > 6
        && matches!(b[0], b'E' | b'W' | b'I' | b'F')
        && b[1..5].iter().all(u8::is_ascii_digit)
        && b[5] == b' ';
    let k3s_log = line.starts_with("time=\"") && line.contains(" level=");
    klog || k3s_log || line.trim().is_empty() || line.starts_with("Warning: ")
}

fn problem(other: &str, use_sudo: bool) -> String {
    let said = field(other, 300);
    match explain(other, use_sudo) {
        Some(hint) => format!("{hint} ({said})"),
        None => format!("kubectl did not answer as expected: {said}"),
    }
}

const BROKE_OFF: &str = "The answer broke off before it was complete: the connection dropped, or kubectl was stopped. Read again.";

/// Rows, a note for what was refused beside them, or an error when there is
/// nothing but refusals: an empty list always means there is nothing. A
/// command that did not end well (`code`) and gave no reason broke off.
fn finish<T>(
    mut items: Vec<T>,
    other: &str,
    cut: bool,
    code: Option<u32>,
    use_sudo: bool,
) -> Result<KubeList<T>, String> {
    let broke_off = other.is_empty() && code != Some(0);
    if items.is_empty() && broke_off {
        return Err(BROKE_OFF.into());
    }
    if items.is_empty() && !other.is_empty() {
        return Err(problem(other, use_sudo));
    }
    let truncated = cut || items.len() > MAX_ROWS;
    items.truncate(MAX_ROWS);
    let note = if broke_off {
        Some(BROKE_OFF.to_string())
    } else {
        (!other.is_empty()).then(|| explain(other, use_sudo).unwrap_or_else(|| field(other, 300)))
    };
    Ok(KubeList {
        items,
        truncated,
        note,
    })
}

/// Undoes Go's `%q`. Text that is not quoted is returned as it is.
fn unquote(s: &str) -> String {
    let Some(inner) = s.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
        return s.to_string();
    };
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let digits = match chars.next() {
            Some('n') => {
                out.push('\n');
                continue;
            }
            Some('t') => {
                out.push('\t');
                continue;
            }
            Some(c @ ('"' | '\\')) => {
                out.push(c);
                continue;
            }
            Some('x') => 2,
            Some('u') => 4,
            Some('U') => 8,
            // Bell, backspace and the like: control characters are dropped.
            Some(_) => continue,
            None => break,
        };
        let hex: String = chars.by_ref().take(digits).collect();
        out.push(
            u32::from_str_radix(&hex, 16)
                .ok()
                .and_then(char::from_u32)
                .unwrap_or(char::REPLACEMENT_CHARACTER),
        );
    }
    out
}

/// A free text field: unquoted, plain, on one line, cut; none when empty.
fn text(s: &str, max: usize) -> Option<String> {
    Some(field(&unquote(s), max)).filter(|t| !t.is_empty())
}

/// A count. Templates print large numbers as `1e+06`; none reads as 0.
fn count(s: &str) -> u64 {
    s.parse::<f64>()
        .ok()
        .filter(|n| n.is_finite() && *n >= 0.0)
        .map_or(0, |n| n as u64)
}

/// A time as the API writes it (`2026-12-23T10:00:00Z`), for the window to
/// turn into an age.
fn time(s: &str) -> Option<String> {
    let ok = (10..=40).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_digit() || matches!(c, 'T' | 'Z' | ':' | '.' | '-' | '+'));
    ok.then(|| s.to_string())
}

/// `"Kind"/"name"`, when the name is one. The API server takes any text for
/// both, so they come quoted like other free text.
fn owner(s: &str) -> Option<(String, String)> {
    let (kind, name) = s
        .strip_prefix('"')?
        .strip_suffix('"')?
        .split_once("\"/\"")?;
    let kind_ok = !kind.is_empty() && kind.len() <= 63 && kind.chars().all(char::is_alphanumeric);
    (kind_ok && check_object(name).is_ok()).then(|| (kind.to_string(), name.to_string()))
}

/// A cluster the server's kubeconfig knows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub name: String,
    pub cluster: String,
    /// The namespace this context starts in, if it names one.
    pub namespace: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contexts {
    /// "kubectl" or "k3s"; none when the server has neither.
    pub tool: Option<String>,
    pub current: Option<String>,
    pub contexts: Vec<Context>,
    /// Contexts left out because Setu cannot use their name.
    pub skipped: usize,
}

/// Reads the output of [`contexts_command`].
pub fn parse_contexts(output: &str, code: Option<u32>, use_sudo: bool) -> Result<Contexts, String> {
    let mut lines = output.lines();
    let tool = match lines.next().map(str::trim) {
        Some("@@none") => None,
        Some(l) => match l.strip_prefix("@@tool ") {
            Some(t) => Some(Tool::parse(t)?),
            None => return Err(problem(output, use_sudo)),
        },
        None => return Err("the server did not answer".into()),
    };
    let mut out = Contexts {
        tool: tool.map(|t| t.id().to_string()),
        current: None,
        contexts: Vec::new(),
        skipped: 0,
    };
    if tool.is_none() {
        return Ok(out);
    }
    let rest = output.split_once('\n').map_or("", |(_, r)| r);
    let (found, other, _) = rows(rest, &["current", "X"]);
    if code != Some(0) && other.is_empty() {
        return Err(BROKE_OFF.into());
    }
    if found.is_empty() {
        return Err(problem(&other, use_sudo));
    }
    let mut current = None;
    for r in found {
        match r.as_slice() {
            ["current", name] => current = Some(unquote(name)),
            ["X", name, cluster, namespace] => {
                let name = unquote(name);
                if check_context(&name).is_err() || out.contexts.len() >= MAX_ROWS {
                    out.skipped += 1;
                    continue;
                }
                let namespace = unquote(namespace);
                out.contexts.push(Context {
                    name,
                    cluster: text(cluster, MAX_NAME).unwrap_or_default(),
                    namespace: check_namespace(&namespace).is_ok().then_some(namespace),
                });
            }
            _ => out.skipped += 1,
        }
    }
    out.current = current.filter(|c| out.contexts.iter().any(|x| x.name == *c));
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Namespace {
    pub name: String,
    /// Active or Terminating.
    pub phase: String,
}

/// Reads the output of [`namespaces_command`]. A login that may not list
/// namespaces is common and can still read its own, so that is a note
/// beside an empty list, not an error.
pub fn parse_namespaces(
    output: &str,
    code: Option<u32>,
    use_sudo: bool,
) -> Result<KubeList<Namespace>, String> {
    let (found, other, cut) = rows(output, &["N"]);
    let items: Vec<Namespace> = found
        .iter()
        .filter_map(|r| match r.as_slice() {
            [_, name, phase] => Some(Namespace {
                name: check_namespace(name).ok()?.to_string(),
                phase: field(phase, 20),
            }),
            _ => None,
        })
        .collect();
    if is_forbidden(&other) {
        return Ok(KubeList {
            items,
            truncated: cut,
            note: explain(&other, use_sudo),
        });
    }
    finish(items, &other, cut, code, use_sudo)
}

/// A Deployment, StatefulSet, DaemonSet, Job or CronJob.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workload {
    pub kind: String,
    pub namespace: String,
    pub name: String,
    pub created: Option<String>,
    /// Pods it should have (a Job: completions it needs).
    pub wanted: u64,
    /// Pods ready (a Job: completions so far).
    pub ready: u64,
    /// Pods already on the newest version.
    pub updated: u64,
    /// Failed pods of a Job.
    pub failed: u64,
    /// Running pods of a Job, or running Jobs of a CronJob.
    pub active: u64,
    /// "Complete" or "Failed", for a Job that ended.
    pub done: Option<String>,
    pub schedule: Option<String>,
    pub suspended: bool,
    pub last_run: Option<String>,
    /// The CronJob a Job was made by.
    pub owner_kind: Option<String>,
    pub owner_name: Option<String>,
    pub images: Vec<String>,
}

const WORKLOAD_KINDS: [&str; 5] = ["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"];

/// Reads the output of [`workloads_command`].
pub fn parse_workloads(
    output: &str,
    code: Option<u32>,
    use_sudo: bool,
) -> Result<KubeList<Workload>, String> {
    let (found, other, cut) = rows(output, &["W"]);
    let items = found
        .iter()
        .filter(|r| r.len() == WORKLOAD_FIELDS && WORKLOAD_KINDS.contains(&r[1]))
        .filter_map(|r| {
            let kind = r[1];
            let (wanted, ready) = match kind {
                "DaemonSet" => (count(r[8]), count(r[9])),
                // A Job that names no number of completions needs one.
                "Job" => (count(r[10]).max(1), count(r[6])),
                "CronJob" => (0, 0),
                _ => (count(r[5]), count(r[6])),
            };
            let (owner_kind, owner_name) = owner(r[14]).unzip();
            Some(Workload {
                kind: kind.to_string(),
                namespace: check_namespace(r[2]).ok()?.to_string(),
                name: check_object(r[3]).ok()?.to_string(),
                created: time(r[4]),
                wanted,
                ready,
                updated: count(r[7]),
                failed: count(r[13]),
                active: count(r[15]),
                done: match r[16] {
                    "Complete" => Some("Complete".into()),
                    "Failed" => Some("Failed".into()),
                    _ => None,
                },
                schedule: text(r[11], 100),
                suspended: r[12] == "true",
                last_run: time(r[17]),
                owner_kind,
                owner_name,
                images: r[18]
                    .split(' ')
                    .filter_map(|i| text(i, MAX_IMAGE))
                    .take(50)
                    .collect(),
            })
        })
        .collect();
    finish(items, &other, cut, code, use_sudo)
}

/// One container of a pod.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodContainer {
    pub name: String,
    pub image: String,
    /// "main", "init" (runs before the others) or "sidecar".
    pub kind: String,
    pub ready: bool,
    pub restarts: u64,
    /// "running", "waiting", "terminated" or "" when there is no status yet.
    pub state: String,
    /// When it started, or ended.
    pub since: Option<String>,
    pub exit_code: Option<i64>,
    pub reason: Option<String>,
    /// The TCP ports it says it listens on.
    pub ports: Vec<u16>,
    #[serde(skip)]
    started: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pod {
    pub namespace: String,
    pub name: String,
    /// In the words `kubectl get pods` uses.
    pub status: String,
    pub ready: u64,
    pub total: u64,
    pub restarts: u64,
    pub node: Option<String>,
    pub ip: Option<String>,
    pub created: Option<String>,
    /// What made it, with a ReplicaSet replaced by its Deployment.
    pub owner_kind: Option<String>,
    pub owner_name: Option<String>,
    pub containers: Vec<PodContainer>,
}

/// The TCP ports in `80/TCP 53/UDP `, each once.
fn tcp_ports(s: &str) -> Vec<u16> {
    let mut found = Vec::new();
    for p in s.split(' ').filter_map(|p| p.strip_suffix("/TCP")) {
        if let Ok(p @ 1..) = p.parse::<u16>() {
            if !found.contains(&p) && found.len() < MAX_PORTS {
                found.push(p);
            }
        }
    }
    found
}

/// Why a container is not simply running: its reason, else its exit code.
fn stopped_reason(c: &PodContainer) -> String {
    match (&c.reason, c.exit_code) {
        (Some(r), _) => r.clone(),
        (None, Some(code)) => format!("ExitCode:{code}"),
        (None, None) => "Unknown".into(),
    }
}

/// The STATUS column of `kubectl get pods`, worked out the same way.
/// `initialized`: the containers that run first are done, so they no longer
/// decide.
fn pod_status(
    phase: &str,
    reason: Option<String>,
    deleted: bool,
    initialized: bool,
    all: &[PodContainer],
) -> String {
    if deleted {
        return "Terminating".into();
    }
    let before: Vec<&PodContainer> = all.iter().filter(|c| c.kind != "main").collect();
    if !initialized && matches!(phase, "Pending" | "Running" | "Failed") {
        for (i, c) in before.iter().enumerate() {
            let finished = c.state == "terminated" && c.exit_code == Some(0);
            if finished || (c.kind == "sidecar" && c.started) {
                continue;
            }
            // No status yet: the pod is not on a node, so its phase says more.
            if c.state.is_empty() {
                break;
            }
            let waiting = c.reason.as_deref().is_some_and(|r| r != "PodInitializing");
            return if c.state == "terminated" || (c.state == "waiting" && waiting) {
                format!("Init:{}", stopped_reason(c))
            } else {
                format!("Init:{i}/{}", before.len())
            };
        }
    }
    let mut status = reason.unwrap_or_else(|| phase.to_string());
    let mut running = false;
    for c in all.iter().filter(|c| c.kind == "main").rev() {
        match c.state.as_str() {
            "waiting" if c.reason.is_some() => status = stopped_reason(c),
            "terminated" => status = stopped_reason(c),
            "running" if c.ready => running = true,
            _ => {}
        }
    }
    if status == "Completed" && running {
        status = "Running".into();
    }
    status
}

/// Reads the output of [`pods_command`].
pub fn parse_pods(
    output: &str,
    code: Option<u32>,
    use_sudo: bool,
) -> Result<KubeList<Pod>, String> {
    struct Raw {
        pod: Pod,
        phase: String,
        reason: Option<String>,
        deleted: bool,
        initialized: bool,
    }
    let (found, other, cut) = rows(output, &["P", "S", "C"]);
    let mut all: Vec<Raw> = Vec::new();
    // Container rows belong to the pod above them; none when it was skipped.
    let mut open = false;
    for r in &found {
        match r.as_slice() {
            ["P", namespace, name, phase, deleted, node, ip, created, by, hash, initialized, reason] =>
            {
                open = check_namespace(namespace).is_ok() && check_object(name).is_ok();
                if !open {
                    continue;
                }
                let made_by = owner(by).map(|(kind, name)| {
                    let deployment = (kind == "ReplicaSet" && !hash.is_empty())
                        .then(|| name.strip_suffix(hash)?.strip_suffix('-'))
                        .flatten()
                        .map(str::to_string);
                    match deployment {
                        Some(d) => ("Deployment".to_string(), d),
                        None => (kind, name),
                    }
                });
                let (owner_kind, owner_name) = made_by.unzip();
                all.push(Raw {
                    pod: Pod {
                        namespace: (*namespace).to_string(),
                        name: (*name).to_string(),
                        status: String::new(),
                        ready: 0,
                        total: 0,
                        restarts: 0,
                        node: text(node, MAX_NAME),
                        ip: text(ip, 45),
                        created: time(created),
                        owner_kind,
                        owner_name,
                        containers: Vec::new(),
                    },
                    phase: field(phase, 20),
                    reason: text(reason, MAX_REASON),
                    deleted: !deleted.is_empty(),
                    initialized: *initialized == "yes",
                });
            }
            ["S", kind @ ("main" | "init" | "sidecar"), name, image, ports] if open => {
                if let (Some(raw), Ok(name)) = (all.last_mut(), check_object(name)) {
                    if raw.pod.containers.len() < MAX_POD_CONTAINERS {
                        raw.pod.containers.push(PodContainer {
                            name: name.to_string(),
                            image: text(image, MAX_IMAGE).unwrap_or_default(),
                            kind: (*kind).to_string(),
                            ready: false,
                            restarts: 0,
                            state: String::new(),
                            since: None,
                            exit_code: None,
                            reason: None,
                            ports: tcp_ports(ports),
                            started: false,
                        });
                    }
                }
            }
            ["C", name, ready, restarts, started, state, since, exit, reason] if open => {
                let c = all
                    .last_mut()
                    .and_then(|raw| raw.pod.containers.iter_mut().find(|c| c.name == *name));
                if let Some(c) = c {
                    c.ready = *ready == "true";
                    c.restarts = count(restarts);
                    c.started = *started == "started";
                    c.state = match *state {
                        "running" | "waiting" | "terminated" => (*state).to_string(),
                        _ => String::new(),
                    };
                    c.since = time(since);
                    c.exit_code = exit.parse().ok();
                    c.reason = text(reason, MAX_REASON);
                }
            }
            _ => {}
        }
    }
    let items = all
        .into_iter()
        .map(|raw| {
            let mut p = raw.pod;
            p.status = pod_status(
                &raw.phase,
                raw.reason,
                raw.deleted,
                raw.initialized,
                &p.containers,
            );
            let counted = || p.containers.iter().filter(|c| c.kind != "init");
            p.total = counted().count() as u64;
            p.ready = counted().filter(|c| c.ready).count() as u64;
            p.restarts = p
                .containers
                .iter()
                .filter(|c| !raw.initialized || c.kind != "init")
                .fold(0u64, |n, c| n.saturating_add(c.restarts));
            p
        })
        .collect();
    finish(items, &other, cut, code, use_sudo)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KubeEvent {
    pub namespace: String,
    pub warning: bool,
    /// What it is about, as `Pod/web-1`.
    pub object: String,
    pub count: u64,
    pub last: Option<String>,
    pub reason: String,
    pub message: String,
}

/// Reads the output of [`events_command`].
pub fn parse_events(
    output: &str,
    code: Option<u32>,
    use_sudo: bool,
) -> Result<KubeList<KubeEvent>, String> {
    let (found, other, cut) = rows(output, &["E"]);
    let items = found
        .iter()
        .filter_map(|r| match r.as_slice() {
            [_, namespace, kind, object_kind, object, times, last, reason, message] => {
                Some(KubeEvent {
                    namespace: check_namespace(namespace).ok()?.to_string(),
                    warning: unquote(kind) == "Warning",
                    object: format!(
                        "{}/{}",
                        text(object_kind, 63).unwrap_or_default(),
                        text(object, MAX_NAME).unwrap_or_default()
                    ),
                    count: count(times).max(1),
                    last: time(last),
                    reason: text(reason, MAX_REASON).unwrap_or_default(),
                    message: text(message, MAX_MESSAGE).unwrap_or_default(),
                })
            }
            _ => None,
        })
        .collect();
    finish(items, &other, cut, code, use_sudo)
}

/// One container's log lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KubeLogs {
    pub text: String,
    /// Older lines were left out.
    pub truncated: bool,
    /// The command, as shown.
    pub command: String,
    /// Why the read stopped early, when it did.
    pub note: Option<String>,
}

/// Whether a line starts with the time `--timestamps` puts before each of
/// the application's own lines. kubectl's own words have none.
fn is_stamped(line: &str) -> bool {
    line.split_once(' ')
        .is_some_and(|(t, _)| t.contains('T') && time(t).is_some())
}

/// Cleans the output of [`logs_command`]. kubectl's own words are never
/// shown as the application's, and the application's (which can hold
/// secrets) never end up in an error or a note.
pub fn parse_logs(
    output: &str,
    code: Option<u32>,
    command: &str,
    use_sudo: bool,
) -> Result<KubeLogs, String> {
    if output.starts_with("unable to retrieve container logs for ") {
        return Err("The node no longer has the logs of this run.".into());
    }
    let mut lines = output;
    let mut note = None;
    if code != Some(0) {
        // What follows the last stamped line is kubectl's.
        let mut end = 0;
        let mut at = 0;
        for line in output.split_inclusive('\n') {
            at += line.len();
            if is_stamped(line) {
                end = at;
            }
        }
        let (app, own) = output.split_at(end);
        // Too much to be an error: a log line whose start was cut away.
        let own = if own.len() > MAX_OTHER {
            ""
        } else {
            own.trim()
        };
        if app.is_empty() {
            return Err(if own.is_empty() {
                BROKE_OFF.into()
            } else {
                problem(own, use_sudo)
            });
        }
        note = Some(if own.is_empty() {
            BROKE_OFF.to_string()
        } else {
            let why = explain(own, use_sudo).unwrap_or_else(|| field(own, 300));
            format!("The read stopped early, so newer lines may be missing: {why}")
        });
        lines = app;
    }
    let (text, truncated) = tail(&plain_text(lines), MAX_LOG_OUTPUT);
    Ok(KubeLogs {
        text,
        truncated,
        command: shown(command),
        note,
    })
}

fn is_forbidden(said: &str) -> bool {
    said.contains("(Forbidden)") || said.contains(" is forbidden")
}

/// The resource types in "cannot list resource "jobs"", each once.
fn refused(said: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for part in said.split("resource \"").skip(1) {
        let name = field(part.split('"').next().unwrap_or_default(), 40);
        if !name.is_empty() && !found.contains(&name) && found.len() < 10 {
            found.push(name);
        }
    }
    found
}

/// Puts common kubectl failures in plain words.
pub fn explain(output: &str, use_sudo: bool) -> Option<String> {
    let lower = output.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    if has(&["a password is required", "a terminal is required"]) {
        return Some("sudo wants a password on this server. Setu never types passwords into sudo: allow kubectl without a password for your user (NOPASSWD in sudoers), or turn off \"Use sudo\".".into());
    }
    if has(&["is not in the sudoers", "not allowed to execute"]) {
        return Some("Your user may not run this with sudo on this server.".into());
    }
    if has(&["permission denied"]) && has(&["kubeconfig", "config file", ".yaml", ".kube"]) {
        return Some(if use_sudo {
            "The kubeconfig on this server could not be read, even with sudo.".into()
        } else {
            "Your user may not read the kubeconfig on this server. Turn on \"Use sudo\", or give your user a kubeconfig of its own.".into()
        });
    }
    if has(&["previous terminated container"]) {
        return Some("This container has no earlier run to show logs from.".into());
    }
    if has(&["is waiting to start"]) {
        return Some(
            "This container has not started yet, so it has no logs. Its state and events say why."
                .into(),
        );
    }
    if is_forbidden(output) {
        let what = refused(output);
        return Some(if what.is_empty() {
            "This cluster login may not read that.".into()
        } else {
            format!("This cluster login may not read {} here.", what.join(", "))
        });
    }
    if has(&["(notfound)"]) {
        return Some(
            "This is gone (it was removed since the list was read). Read the list again.".into(),
        );
    }
    if has(&[
        "unauthorized",
        "you must be logged in",
        "provide credentials",
    ]) {
        return Some("The cluster did not accept this server's login for it. It may have expired: sign in to the cluster again on the server.".into());
    }
    if has(&["x509:", "certificate"]) {
        return Some("The cluster's certificate could not be checked from this server (expired, or signed by an authority its kubeconfig does not know).".into());
    }
    if has(&[
        "was refused",
        "connection refused",
        "unable to connect to the server",
        "no route to host",
        "i/o timeout",
        "deadline exceeded",
        "timeout exceeded",
    ]) {
        return Some("kubectl on this server could not reach the cluster. It may be stopped, or the server may have no route to it.".into());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    type Read<T> = Result<KubeList<T>, String>;

    /// The parsers for a command that ended with exit code 0.
    fn parse_contexts(out: &str, sudo: bool) -> Result<Contexts, String> {
        super::parse_contexts(out, Some(0), sudo)
    }
    fn parse_namespaces(out: &str, sudo: bool) -> Read<Namespace> {
        super::parse_namespaces(out, Some(0), sudo)
    }
    fn parse_workloads(out: &str, sudo: bool) -> Read<Workload> {
        super::parse_workloads(out, Some(0), sudo)
    }
    fn parse_pods(out: &str, sudo: bool) -> Read<Pod> {
        super::parse_pods(out, Some(0), sudo)
    }
    fn parse_events(out: &str, sudo: bool) -> Read<KubeEvent> {
        super::parse_events(out, Some(0), sudo)
    }

    fn scope() -> Scope {
        Scope::new(Tool::Kubectl, "prod", false).unwrap_or_else(|e| panic!("{e}"))
    }

    /// Every command this module can build.
    fn every_command() -> Vec<String> {
        let s = scope();
        let mut all = vec![
            contexts_command(false),
            contexts_command(true),
            namespaces_command(&s),
        ];
        for ns in [None, Some("shop")] {
            all.push(workloads_command(&s, ns).unwrap_or_default());
            all.push(pods_command(&s, ns).unwrap_or_default());
            all.push(events_command(&s, ns, None).unwrap_or_default());
        }
        all.push(events_command(&s, Some("shop"), Some("web-1")).unwrap_or_default());
        for previous in [false, true] {
            all.push(logs_command(&s, "shop", "web-1", "web", 200, previous).unwrap_or_default());
        }
        all
    }

    #[test]
    fn only_reads_and_never_secrets() {
        for cmd in every_command() {
            assert!(!cmd.is_empty());
            let lower = cmd.to_ascii_lowercase();
            for word in [
                "secret",
                "configmap",
                ".env",
                "envfrom",
                ".command",
                ".args",
                "annotations",
                "json",
                "yaml",
                "describe",
                "--raw",
                "token",
                ".data",
            ] {
                assert!(!lower.contains(word), "{word} in {cmd}");
            }
            for verb in [
                " delete ",
                " apply ",
                " create ",
                " edit ",
                " exec ",
                " patch ",
                " scale ",
                " rollout ",
                " cp ",
                " port-forward ",
                " run ",
                " replace ",
                " drain ",
                " label ",
            ] {
                assert!(!lower.contains(verb), "{verb} in {cmd}");
            }
            assert!(
                cmd.contains(" get ") || cmd.contains(" logs ") || cmd.contains(" config view "),
                "{cmd}"
            );
            // Labels are read one by name, never the whole map.
            assert_eq!(
                cmd.matches(".labels").count(),
                cmd.matches(r#"{{with .metadata.labels}}{{with index . "pod-template-hash"}}"#)
                    .count(),
                "{cmd}"
            );
        }
    }

    #[test]
    fn names_are_checked() {
        for good in ["shop", "kube-system", "a", "1a"] {
            assert_eq!(check_namespace(good), Ok(good));
        }
        for good in ["web-dcb66ddd-7cgc8", "a.b.c", "cache-0"] {
            assert_eq!(check_object(good), Ok(good));
        }
        for good in [
            "default",
            "arn:aws:eks:eu-west-1:1234:cluster/prod",
            "gke_proj_europe-west1_main",
            "admin@prod.example.com",
        ] {
            assert_eq!(check_context(good), Ok(good));
        }
        let long = "a".repeat(254);
        for bad in [
            "",
            "-x",
            "--all",
            "a b",
            "$(id)",
            "a;b",
            "a'b",
            "a\"b",
            "a\nb",
            "`id`",
            "a|b",
            "a&b",
            "a\\b",
            "a*b",
            "é",
            long.as_str(),
        ] {
            assert!(check_context(bad).is_err(), "{bad:?}");
            assert!(check_object(bad).is_err(), "{bad:?}");
            assert!(check_namespace(bad).is_err(), "{bad:?}");
        }
        assert!(check_namespace("a.b").is_err());
        assert!(check_namespace(&"a".repeat(64)).is_err());
        assert!(check_object("Web").is_err());
        assert!(check_object("web-").is_err());
        assert!(Tool::parse("kubectl; id").is_err());
        assert!(Scope::new(Tool::Kubectl, "a b", false).is_err());
    }

    #[test]
    fn commands_are_exact() {
        let s = scope();
        assert!(namespaces_command(&s).starts_with(
            "export LC_ALL=C; kubectl --context=prod --request-timeout=20s get namespaces -o go-template='"
        ));
        assert!(pods_command(&s, None).is_ok_and(|c| c.contains(
            "kubectl --context=prod --request-timeout=20s get pods --all-namespaces -o "
        )));
        assert!(
            workloads_command(&s, Some("shop")).is_ok_and(|c| c.contains(
                " get deployments,statefulsets,daemonsets,jobs,cronjobs --namespace=shop -o "
            ))
        );
        assert!(
            events_command(&s, Some("shop"), Some("web-1")).is_ok_and(|c| c.contains(
                " get events --namespace=shop --field-selector=involvedObject.name=web-1 -o "
            ))
        );
        let k3s = Scope::new(Tool::K3s, "default", true).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            logs_command(&k3s, "shop", "web-1", "web", 9, true).as_deref(),
            Ok("export LC_ALL=C; sudo -n k3s kubectl --context=default --request-timeout=20s logs --namespace=shop --container=web --tail=50 --timestamps --previous web-1 2>&1")
        );
        assert!(logs_command(&s, "shop", "web-1", "web", 99_999, false)
            .is_ok_and(|c| c.contains("--tail=5000 ") && !c.contains("--previous")));
        assert!(logs_command(&s, "shop", "web-1", "a;b", 50, false).is_err());
        assert!(logs_command(&s, "a b", "web-1", "web", 50, false).is_err());
        assert!(pods_command(&s, Some("$(id)")).is_err());
        assert!(events_command(&s, Some("shop"), Some("a=b,c=d")).is_err());
        assert!(contexts_command(true).contains("sudo -n kubectl config view"));
        assert!(!contexts_command(false).contains("sudo"));
    }

    #[test]
    fn templates_hold_no_quote_that_would_end_them() {
        for cmd in every_command() {
            let quotes = cmd.matches('\'').count();
            let templates = cmd.matches("go-template='").count();
            assert_eq!(quotes, templates * 2, "{cmd}");
        }
    }

    /// A command policy may split a line where a shell would. These commands
    /// are one command, so one rule must be able to allow them.
    #[test]
    fn a_policy_sees_one_command() {
        for cmd in every_command() {
            if cmd.contains("config view") {
                continue;
            }
            let c = policy_text(&cmd);
            assert!(!c.contains([';', '|', '&', '`', '(', ')', '\n']), "{c}");
        }
    }

    #[test]
    fn the_command_shown_is_short() {
        let s = scope();
        assert_eq!(
            pods_command(&s, Some("shop")).map(|c| shown(&c)).as_deref(),
            Ok("kubectl --context=prod --request-timeout=20s get pods --namespace=shop")
        );
        assert_eq!(
            logs_command(&s, "shop", "web-1", "web", 200, false)
                .map(|c| shown(&c))
                .as_deref(),
            Ok("kubectl --context=prod --request-timeout=20s logs --namespace=shop --container=web --tail=200 --timestamps web-1")
        );
    }

    #[test]
    fn contexts_are_read() {
        let out = "@@tool kubectl\ncurrent\tprod\nX\tprod\t\"prod-cluster\"\tshop\nX\tstaging\t\"s\"\t\nX\tbad name\t\"x\"\t\n";
        let c = parse_contexts(out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(c.tool.as_deref(), Some("kubectl"));
        assert_eq!(c.current.as_deref(), Some("prod"));
        assert_eq!(c.contexts.len(), 2);
        assert_eq!(c.contexts[0].cluster, "prod-cluster");
        assert_eq!(c.contexts[0].namespace.as_deref(), Some("shop"));
        assert_eq!(c.contexts[1].namespace, None);
        assert_eq!(c.skipped, 1);

        let none = parse_contexts("@@none\n", false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(none.tool, None);
        let k3s = parse_contexts(
            "@@tool k3s\ncurrent\tdefault\nX\tdefault\t\"default\"\t\n",
            true,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(k3s.tool.as_deref(), Some("k3s"));
        // kubectl there but no kubeconfig: not an error, just nothing to choose.
        let empty =
            parse_contexts("@@tool kubectl\ncurrent\t\n", false).unwrap_or_else(|e| panic!("{e}"));
        assert!(empty.contexts.is_empty() && empty.current.is_none());
        // A current context that is not listed is not used.
        let gone = parse_contexts("@@tool kubectl\ncurrent\tzzz\nX\ta\t\"c\"\t\n", false)
            .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(gone.current, None);
        let e = parse_contexts(
            "@@tool k3s\nerror: error loading config file \"/etc/rancher/k3s/k3s.yaml\": open /etc/rancher/k3s/k3s.yaml: permission denied\n",
            false,
        )
        .err()
        .unwrap_or_default();
        assert!(e.contains("Use sudo"), "{e}");
        assert!(parse_contexts("", false).is_err());
    }

    const T: &str = "2026-12-23T10:00:00Z";

    fn pod(line: &str, more: &str) -> Pod {
        let l = parse_pods(&format!("{line}\n{more}"), false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.items.len(), 1);
        l.items
            .into_iter()
            .next()
            .unwrap_or_else(|| panic!("no pod"))
    }

    fn head(phase: &str, deleted: &str, reason: &str) -> String {
        format!("P\tshop\tweb-5d9-x1\t{phase}\t{deleted}\tnode1\t10.0.0.7\t{T}\t\"ReplicaSet\"/\"web-5d9\"\t5d9\t\t{reason}")
    }

    /// The same, once the pod's init containers have all run.
    fn head_ready(phase: &str) -> String {
        head(phase, "", "").replace("\t5d9\t\t", "\t5d9\tyes\t")
    }

    #[test]
    fn a_running_pod_is_read() {
        let p = pod(
            &head("Running", "", ""),
            &format!("S\tinit\tprep\t\"busybox:1\"\t\nS\tmain\tweb\t\"nginx:1.27\"\t\nS\tmain\tside\t\"busybox:1\"\t\nC\tprep\ttrue\t0\t\tterminated\t{T}\t0\t\"Completed\"\nC\tweb\ttrue\t2\tstarted\trunning\t{T}\t\t\nC\tside\tfalse\t1\tstarted\trunning\t{T}\t\t\n"),
        );
        assert_eq!(
            (p.namespace.as_str(), p.name.as_str()),
            ("shop", "web-5d9-x1")
        );
        assert_eq!(p.status, "Running");
        assert_eq!((p.ready, p.total, p.restarts), (1, 2, 3));
        assert_eq!(p.node.as_deref(), Some("node1"));
        assert_eq!(p.ip.as_deref(), Some("10.0.0.7"));
        assert_eq!(p.created.as_deref(), Some(T));
        // The ReplicaSet is named after its Deployment and the hash label.
        assert_eq!(p.owner_kind.as_deref(), Some("Deployment"));
        assert_eq!(p.owner_name.as_deref(), Some("web"));
        assert_eq!(p.containers.len(), 3);
        assert_eq!(p.containers[1].image, "nginx:1.27");
        assert_eq!(p.containers[1].state, "running");
        assert_eq!(p.containers[1].since.as_deref(), Some(T));
        assert_eq!(p.containers[0].kind, "init");
        assert_eq!(p.containers[0].exit_code, Some(0));
    }

    #[test]
    fn pod_status_uses_the_words_kubectl_uses() {
        let main = "S\tmain\tweb\t\"i\"\t\n";
        let st = |h: String, m: &str| pod(&h, m).status;
        assert_eq!(st(head("Pending", "", ""), main), "Pending");
        assert_eq!(
            st(
                head("Running", "", ""),
                &format!("{main}C\tweb\tfalse\t9\t\twaiting\t\t\t\"CrashLoopBackOff\"\n")
            ),
            "CrashLoopBackOff"
        );
        assert_eq!(
            st(
                head("Failed", "", ""),
                &format!("{main}C\tweb\tfalse\t0\t\tterminated\t{T}\t3\t\n")
            ),
            "ExitCode:3"
        );
        assert_eq!(st(head("Failed", "", "\"Evicted\""), main), "Evicted");
        assert_eq!(st(head("Running", T, ""), main), "Terminating");
        assert_eq!(
            st(
                head("Succeeded", "", ""),
                &format!("{main}C\tweb\tfalse\t0\t\tterminated\t{T}\t0\t\"Completed\"\n")
            ),
            "Completed"
        );
        let two = "S\tinit\ta\t\"i\"\t\nS\tinit\tb\t\"i\"\t\nS\tmain\tweb\t\"i\"\t\n";
        assert_eq!(
            st(head("Pending", "", ""), &format!("{two}C\ta\ttrue\t0\t\tterminated\t{T}\t0\t\"Completed\"\nC\tb\tfalse\t0\t\trunning\t{T}\t\t\nC\tweb\tfalse\t0\t\twaiting\t\t\t\"PodInitializing\"\n")),
            "Init:1/2"
        );
        assert_eq!(
            st(head("Pending", "", ""), &format!("{two}C\ta\tfalse\t4\t\twaiting\t\t\t\"CrashLoopBackOff\"\nC\tweb\tfalse\t0\t\twaiting\t\t\t\"PodInitializing\"\n")),
            "Init:CrashLoopBackOff"
        );
        // Once the init containers have run, a crashing sidecar no longer
        // makes the pod "Init:…"; before that it does.
        let crash = "S\tsidecar\tlog\t\"i\"\t\nS\tinit\tprep\t\"i\"\t\nS\tmain\tweb\t\"i\"\t\nC\tlog\tfalse\t4\t\twaiting\t\t\t\"CrashLoopBackOff\"\nC\tprep\ttrue\t2\t\tterminated\t\t0\t\"Completed\"\nC\tweb\ttrue\t1\tstarted\trunning\t\t\t\n";
        let p = pod(&head_ready("Running"), crash);
        assert_eq!((p.status.as_str(), p.ready, p.total), ("Running", 1, 2));
        // Restarts of an init container that is done are not counted.
        assert_eq!(p.restarts, 5);
        let p = pod(&head("Pending", "", ""), crash);
        assert_eq!(
            (p.status.as_str(), p.restarts),
            ("Init:CrashLoopBackOff", 7)
        );
        // A sidecar keeps running; it does not hold the pod in Init, and it
        // counts as one of the pod's containers, as kubectl counts it.
        let side = "S\tsidecar\tlog\t\"i\"\t\nS\tmain\tweb\t\"i\"\t\n";
        let p = pod(&head("Running", "", ""), &format!("{side}C\tlog\ttrue\t0\tstarted\trunning\t{T}\t\t\nC\tweb\ttrue\t0\tstarted\trunning\t{T}\t\t\n"));
        assert_eq!((p.status.as_str(), p.ready, p.total), ("Running", 2, 2));
    }

    #[test]
    fn workloads_are_read() {
        let out = format!(
            "W\tDeployment\tshop\tweb\t{T}\t3\t2\t3\t\t\t\t\t\t\t\t\t\t\t\"nginx:1.27\" \"busybox:1\" \n\
W\tDeployment\tshop\toff\t{T}\t\t\t\t\t\t\t\t\t\t\t\t\t\t\"x\" \n\
W\tDaemonSet\tshop\tagent\t{T}\t\t\t\t4\t4\t\t\t\t\t\t\t\t\t\"a\" \n\
W\tJob\tshop\treport-1\t{T}\t\t\t\t\t\t1\t\t\t2\t\"CronJob\"/\"report\"\t\tFailed\t\t\"b\" \n\
W\tCronJob\tshop\treport\t{T}\t\t\t\t\t\t\t\"*/5 * * * *\"\ttrue\t\t\t1\t\t{T}\t\"b\" \n\
W\tSecret\tshop\tnope\t{T}\t\t\t\t\t\t\t\t\t\t\t\t\t\t\n"
        );
        let l = parse_workloads(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.items.len(), 5);
        let w = &l.items[0];
        assert_eq!((w.kind.as_str(), w.wanted, w.ready), ("Deployment", 3, 2));
        assert_eq!(w.updated, 3);
        assert_eq!(w.images, vec!["nginx:1.27", "busybox:1"]);
        assert_eq!((l.items[1].wanted, l.items[1].ready), (0, 0));
        assert_eq!((l.items[2].wanted, l.items[2].ready), (4, 4));
        let j = &l.items[3];
        assert_eq!((j.wanted, j.ready, j.failed), (1, 0, 2));
        assert_eq!(j.owner_name.as_deref(), Some("report"));
        let c = &l.items[4];
        assert_eq!(c.schedule.as_deref(), Some("*/5 * * * *"));
        assert!(c.suspended);
        assert_eq!((c.active, c.last_run.as_deref()), (1, Some(T)));
        assert_eq!(j.done.as_deref(), Some("Failed"));
        assert_eq!(l.note, None);
    }

    #[test]
    fn forbidden_is_a_note_not_an_empty_list() {
        let refused = "Error from server (Forbidden): jobs.batch is forbidden: User \"joe\" cannot list resource \"jobs\" in API group \"batch\" in the namespace \"shop\"\n";
        let row = format!("W\tDeployment\tshop\tweb\t{T}\t1\t1\t1\t\t\t\t\t\t\t\t\t\t\t\"x\" \n");
        let l =
            parse_workloads(&format!("{row}{refused}"), false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.items.len(), 1);
        assert!(l
            .note
            .is_some_and(|n| n.contains("may not") && n.contains("jobs")));
        // Nothing but a refusal is an error, never "there is nothing".
        let e = parse_pods(refused, false).err().unwrap_or_default();
        assert!(e.contains("may not"), "{e}");
        // Many logins may see one namespace only. No cluster has none, so
        // an empty list with a note cannot be mistaken for "there is nothing".
        let l = parse_namespaces(refused, false).unwrap_or_else(|e| panic!("{e}"));
        assert!(l.items.is_empty() && l.note.is_some());
        assert!(parse_namespaces(
            "error: You must be logged in to the server (Unauthorized)\n",
            false
        )
        .is_err());
        assert!(parse_events(refused, false).is_err());
        // No output at all is an empty list.
        assert!(parse_pods("", false).is_ok_and(|l| l.items.is_empty() && l.note.is_none()));
    }

    #[test]
    fn free_text_cannot_forge_a_row() {
        let out = format!(
            "E\tshop\tWarning\tPod\tweb-1\t7\t{T}\t\"BackOff\"\t\"first\\nE\\tshop\\tNormal\\u001b[31m \\\"q\\\"\"\n"
        );
        let l = parse_events(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.items.len(), 1);
        let e = &l.items[0];
        assert!(e.warning);
        assert_eq!((e.object.as_str(), e.count), ("Pod/web-1", 7));
        assert_eq!(e.reason, "BackOff");
        assert_eq!(e.message, "first E shop Normal \"q\"");
        // Rows with a name that is not one, or the wrong shape, are left out.
        let bad = format!("P\tshop\t$(id)\tRunning\t\t\t\t{T}\t\t\t\nP\tshop\n");
        assert!(!parse_pods(&bad, false).is_ok_and(|l| !l.items.is_empty()));
    }

    /// Owner references are free text to the API server, so whoever may make
    /// a pod in one namespace chooses them.
    #[test]
    fn an_owner_cannot_forge_a_row() {
        for cmd in every_command() {
            assert_eq!(
                cmd.matches("ownerReferences").count(),
                cmd.matches(
                    r#"{{range .metadata.ownerReferences}}{{if .controller}}{{printf "%q/%q" .kind .name}}{{end}}{{end}}"#
                )
                .count(),
                "{cmd}"
            );
        }
        let forged = head("Running", "", "").replace(
            "\"ReplicaSet\"",
            "\"X\\nP\\tkube-system\\tcoredns-1\\tFailed\"",
        );
        let p = pod(&forged, "");
        assert_eq!((p.owner_kind, p.owner_name), (None, None));
    }

    #[test]
    fn a_read_that_broke_off_never_looks_empty_or_whole() {
        for code in [None, Some(137)] {
            let broke = |e: Option<String>| {
                let e = e.unwrap_or_default();
                assert!(e.contains("broke off"), "{e}");
            };
            broke(super::parse_pods("", code, false).err());
            broke(super::parse_workloads("", code, false).err());
            broke(super::parse_events("", code, false).err());
            broke(super::parse_namespaces("", code, false).err());
            broke(super::parse_contexts("@@tool kubectl\ncurrent\t\"a\"\n", code, false).err());
            let l = super::parse_namespaces("N\tshop\tActive\n", code, false)
                .unwrap_or_else(|e| panic!("{e}"));
            assert_eq!(l.items.len(), 1);
            broke(l.note);
        }
        // A refusal says why itself.
        let e = super::parse_pods("error: x\n", Some(1), false)
            .err()
            .unwrap_or_default();
        assert!(e.contains('x') && !e.contains("broke off"), "{e}");
    }

    #[test]
    fn a_log_read_that_fails_half_way_keeps_the_lines_and_quotes_none() {
        let cmd = logs_command(&scope(), "shop", "web-1", "web", 50, false).unwrap_or_default();
        let app = format!("{T} password=hunter2 connection refused\n{T} second\n");
        let l = parse_logs(
            &format!("{app}error: stream closed\n"),
            Some(1),
            &cmd,
            false,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.text, app);
        let note = l.note.unwrap_or_default();
        assert!(note.contains("stream closed"), "{note}");
        assert!(
            !note.contains("hunter2") && !note.contains("reach"),
            "{note}"
        );
        let l = parse_logs(&app, None, &cmd, false).unwrap_or_else(|e| panic!("{e}"));
        assert!(l.note.is_some_and(|n| n.contains("broke off")));
        // One line so long that its time was cut away is not quoted either.
        let long = "hunter2 ".repeat(MAX_LOG_OUTPUT / 4);
        let e = parse_logs(&long, None, &cmd, false)
            .err()
            .unwrap_or_default();
        assert!(!e.is_empty() && !e.contains("hunter2"), "{e}");
        assert!(parse_logs(&app, Some(0), &cmd, false).is_ok_and(|l| l.note.is_none()));
    }

    #[test]
    fn cut_output_says_so() {
        let row = |i: usize| format!("N\tns{i}\tActive\n");
        let many: String = (0..MAX_ROWS + 5).map(row).collect();
        let l = parse_namespaces(&many, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.items.len(), MAX_ROWS);
        assert!(l.truncated);
        // The oldest output is dropped at the cap, so the first line is partial.
        let mut big = "N\ths-cut\tActive\n".to_string();
        big.push_str(&"N\tns\tActive\n".repeat(MAX_LIST_OUTPUT / 12 + 1));
        let l = parse_namespaces(&big, false).unwrap_or_else(|e| panic!("{e}"));
        assert!(l.truncated);
        assert!(l.items.iter().all(|n| n.name == "ns"));
    }

    #[test]
    fn failures_are_explained() {
        let says = |s: &str, words: &str| {
            let e = parse_pods(s, false).err().unwrap_or_default();
            assert!(e.contains(words), "{e}");
        };
        says("E1223 17:39:54.195347 12374 memcache.go:265] \"Unhandled Error\" err=\"x\"\nThe connection to the server 127.0.0.1:6499 was refused - did you specify the right host or port?\n", "could not reach the cluster");
        says("Unable to connect to the server: net/http: request canceled while waiting for connection (Client.Timeout exceeded)\n", "could not reach the cluster");
        says("Unable to connect to the server: tls: failed to verify certificate: x509: certificate has expired\n", "certificate");
        says(
            "error: You must be logged in to the server (Unauthorized)\n",
            "did not accept",
        );
        says("error: error loading config file \"/root/.kube/config\": open /root/.kube/config: permission denied\n", "Use sudo");
        // k3s's own kubectl warns first; the warning alone is not a problem.
        let k3s = "time=\"2026-12-23T17:47:51Z\" level=warning msg=\"Unable to read /etc/rancher/k3s/k3s.yaml\"\n";
        assert!(parse_pods(k3s, false).is_ok_and(|l| l.note.is_none()));
        says("sudo: a password is required\n", "sudo wants a password");
        says("error: something new\n", "something new");
        assert!(!parse_pods(
            "E1223 17:39:54.195347 12374 memcache.go:265] secret-ish\nerror: x\n",
            false
        )
        .err()
        .unwrap_or_default()
        .contains("memcache"));
    }

    #[test]
    fn logs_are_cleaned_and_failures_are_errors() {
        let cmd = logs_command(&scope(), "shop", "web-1", "web", 50, false).unwrap_or_default();
        let l = parse_logs("a\u{1b}[31mred\u{1b}[0m\r\nb\n", Some(0), &cmd, false)
            .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(l.text, "ared\nb\n");
        assert!(l.command.starts_with("kubectl --context=prod"));
        let err = |s: &str| {
            parse_logs(s, Some(1), &cmd, false)
                .err()
                .unwrap_or_default()
        };
        assert!(err("Error from server (NotFound): pods \"web-1\" not found\n").contains("gone"));
        assert!(err("Error from server (BadRequest): previous terminated container \"web\" in pod \"web-1\" not found\n").contains("no earlier run"));
        assert!(err("Error from server (BadRequest): container \"web\" in pod \"web-1\" is waiting to start: ContainerCreating\n").contains("not started"));
        // The node answers this with exit code 0; an application's own
        // lines always start with a timestamp.
        let gone = parse_logs(
            "unable to retrieve container logs for docker://b129e018",
            Some(0),
            &cmd,
            false,
        );
        assert!(gone.err().unwrap_or_default().contains("no longer has"));
        assert!(parse_logs(
            "2026-12-23T10:00:00Z unable to retrieve container logs for x",
            Some(0),
            &cmd,
            false
        )
        .is_ok());
    }

    fn object(kind: &str, name: &str) -> Object {
        Object::new(kind, "shop", name).unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn changes_are_exact_commands() {
        let run = |kind: &str, change: Change| {
            change_command(&scope(), &object(kind, "web"), change)
                .map(|c| policy_text(&c).to_string())
        };
        let start = "kubectl --context=prod --request-timeout=20s";
        assert_eq!(
            run("Deployment", Change::Restart),
            Ok(format!(
                "{start} rollout restart --namespace=shop deployment/web"
            ))
        );
        assert_eq!(
            run("StatefulSet", Change::Scale { from: 3, to: 0 }),
            Ok(format!(
                "{start} scale --namespace=shop --current-replicas=3 --replicas=0 statefulset/web"
            ))
        );
        assert_eq!(
            run("Pod", Change::Delete),
            Ok(format!(
                "{start} delete --namespace=shop --wait=false pod/web"
            ))
        );
        let root = Scope::new(Tool::K3s, "default", true).unwrap_or_else(|e| panic!("{e}"));
        let c = change_command(&root, &object("DaemonSet", "agent"), Change::Restart);
        assert_eq!(
            c.as_deref().map(shown),
            Ok("sudo -n k3s kubectl --context=default --request-timeout=20s rollout restart --namespace=shop daemonset/agent".into())
        );
    }

    #[test]
    fn only_changes_that_fit_the_object_are_built() {
        let scale = Change::Scale { from: 1, to: 2 };
        for (kind, change) in [
            ("DaemonSet", scale),
            ("Pod", scale),
            ("Pod", Change::Restart),
            ("Deployment", Change::Delete),
            ("StatefulSet", Change::Delete),
            ("DaemonSet", Change::Delete),
        ] {
            assert!(
                change_command(&scope(), &object(kind, "web"), change).is_err(),
                "{kind} {change:?}"
            );
        }
        for kind in ["Job", "Namespace", "deployment", "pods", "", "Pod,Secret"] {
            assert!(Object::new(kind, "shop", "web").is_err(), "{kind}");
        }
        for name in [
            "", "-n", "a b", "web;id", "$(id)", "--all", "web/x", "a'b", "a\nb",
        ] {
            assert!(Object::new("Pod", "shop", name).is_err(), "{name:?}");
            assert!(Object::new("Pod", name, "web").is_err(), "{name:?}");
        }
    }

    #[test]
    fn a_change_is_read_from_the_window_strictly() {
        assert_eq!(Change::parse("restart", None, None), Ok(Change::Restart));
        assert_eq!(Change::parse("delete", None, None), Ok(Change::Delete));
        assert_eq!(
            Change::parse("scale", Some(3), Some(5)),
            Ok(Change::Scale { from: 3, to: 5 })
        );
        assert!(Change::parse("scale", None, Some(5)).is_err());
        assert!(Change::parse("scale", Some(3), None).is_err());
        assert!(Change::parse("scale", Some(3), Some(3)).is_err());
        assert!(Change::parse("scale", Some(3), Some(MAX_REPLICAS)).is_ok());
        assert!(Change::parse("scale", Some(3), Some(MAX_REPLICAS + 1)).is_err());
        assert!(Change::parse("drain", None, None).is_err());
    }

    #[test]
    fn changes_are_never_forced_or_wide() {
        let s = scope();
        let mut all = Vec::new();
        for kind in ["Deployment", "StatefulSet", "DaemonSet", "Pod"] {
            let o = object(kind, "web");
            for change in [
                Change::Restart,
                Change::Scale { from: 1, to: 0 },
                Change::Delete,
            ] {
                all.extend(change_command(&s, &o, change));
            }
            all.extend(forward_command(&s, &o, 80));
        }
        assert_eq!(all.len(), 9);
        for cmd in all {
            assert!(cmd.starts_with("export LC_ALL=C; kubectl --context=prod "));
            for word in [
                "--force",
                "--all",
                "grace-period",
                "selector",
                " -l",
                "0.0.0.0",
                "--now",
                "--cascade",
                " -A",
            ] {
                assert!(!cmd.contains(word), "{word} in {cmd}");
            }
            assert_eq!(cmd.matches('/').count(), 1, "one object: {cmd}");
        }
    }

    #[test]
    fn a_forward_listens_on_the_hosts_loopback_only() {
        assert_eq!(
            forward_command(&scope(), &object("Deployment", "web"), 8080)
                .as_deref()
                .map(shown),
            Ok("kubectl --context=prod --request-timeout=20s port-forward --address=127.0.0.1 --pod-running-timeout=20s --namespace=shop deployment/web :8080".into())
        );
        assert!(forward_command(&scope(), &object("Pod", "web-1"), 0).is_err());
        assert!(forward_command(&scope(), &object("DaemonSet", "agent"), 80).is_err());
    }

    #[test]
    fn the_forwarded_port_is_read_from_a_whole_true_line() {
        let ok = "Forwarding from 127.0.0.1:43211 -> 80\r\n";
        assert_eq!(forwarded_port(ok, 80), Some(43211));
        assert_eq!(
            forwarded_port(&format!("Warning: old\r\n{ok}"), 80),
            Some(43211)
        );
        for not in [
            // Still arriving.
            "Forwarding from 127.0.0.1:432",
            "Forwarding from 127.0.0.1:43211 -> 80",
            "Forwarding from 127.0.0.1:43211 -> 8080\r\n",
            "Forwarding from 10.0.0.9:43211 -> 80\r\n",
            "Forwarding from [::1]:43211 -> 80\r\n",
            "Forwarding from 127.0.0.1:0 -> 80\r\n",
            "Forwarding from 127.0.0.1:99999 -> 80\r\n",
            "x Forwarding from 127.0.0.1:43211 -> 80\r\n",
            "",
        ] {
            assert_eq!(forwarded_port(not, 80), None, "{not:?}");
        }
    }

    #[test]
    fn failed_changes_are_explained() {
        let command = change_command(
            &scope(),
            &object("Deployment", "web"),
            Change::Scale { from: 7, to: 4 },
        )
        .unwrap_or_default();
        let done = change_result(&command, "deployment.apps/web scaled\n", Some(0), false);
        assert!(done.ok && done.hint.is_none());
        assert_eq!(done.output, "deployment.apps/web scaled");
        assert!(done.command.starts_with("kubectl --context=prod"));
        let hint = |out: &str| {
            let r = change_result(&command, out, Some(1), false);
            assert!(!r.ok);
            r.hint.unwrap_or_default()
        };
        let moved = hint("error: Expected replicas to be 7, was 3\n");
        assert!(moved.contains("changed since"), "{moved}");
        let no = hint("Error from server (Forbidden): deployments.apps \"web\" is forbidden: User \"dev\" cannot patch resource \"deployments/scale\" in API group \"apps\" in the namespace \"shop\"\n");
        assert_eq!(
            no,
            "This cluster login may not change that (deployments/scale)."
        );
        assert!(hint("Error from server (NotFound): pods \"x\" not found").contains("is gone"));
        // No answer at all is not a success.
        assert!(!change_result(&command, "", None, false).ok);
    }

    #[test]
    fn a_forward_that_ended_says_why_and_whether_to_try_again() {
        let p = |out: &str| forward_problem(out, 8443, false);
        let refused = p("Forwarding from 127.0.0.1:39525 -> 8443\r\nHandling connection for 39525\r\nE1227 09:38:10.069950   27365 portforward.go:413] \"Unhandled Error\" err=<\r\n\tan error occurred forwarding 39525 -> 8443: error forwarding port 8443 to pod 6b: socat E connect(5, AF=2 127.0.0.1:8443, 16): Connection refused\r\n >\r\nerror: lost connection to pod\r\n");
        assert!(
            refused.message.contains("listens on port 8443"),
            "{}",
            refused.message
        );
        assert!(!refused.lasting);
        let lost = p("Forwarding from 127.0.0.1:1 -> 8443\r\nE1227 09:38:18.193679   27475 portforward.go:413] \"Unhandled Error\" err=\"an error occurred forwarding: container not running (9f)\"\r\nerror: lost connection to pod\r\n");
        assert!(
            lost.message.contains("stopped or was replaced"),
            "{}",
            lost.message
        );
        assert!(!lost.lasting);
        let none = p("error: timed out waiting for the condition\r\n");
        assert!(
            none.message.contains("No pod of it was running"),
            "{}",
            none.message
        );
        assert!(!none.lasting);
        let no = p("Error from server (Forbidden): pods \"web-1\" is forbidden: User \"dev\" cannot create resource \"pods/portforward\" in API group \"\" in the namespace \"shop\"\r\n");
        assert_eq!(no.message, "This cluster login may not forward ports here.");
        assert!(no.lasting);
        assert!(p("Error from server (NotFound): pods \"web-1\" not found\r\n").lasting);
        assert!(p("sudo: a password is required\r\n").lasting);
        let down = p("The connection to the server 10.0.0.1:6443 was refused - did you specify the right host or port?\r\n");
        assert!(
            down.message.contains("could not reach the cluster") && !down.lasting,
            "{}",
            down.message
        );
        // The API server restarting says many things; none of them lasts.
        for busy in [
            "Error from server (ServiceUnavailable): the server is currently unable to handle the request",
            "Error from server (InternalError): an error on the server",
            "error: \u{1b}[33;1mWarning:\u{1b}[0m something new",
        ] {
            assert!(!p(&format!("{busy}\r\n")).lasting, "{busy}");
        }
        let asleep = p(
            "error: unable to forward port because pod is not running. Current status=Pending\r\n",
        );
        assert!(
            asleep.message.contains("is not running") && !asleep.lasting,
            "{}",
            asleep.message
        );
        // Dropped without a word, and escapes in an unknown error.
        assert!(!p("").lasting && !p("").message.is_empty());
        assert!(!p("error: \u{1b}[31modd\r\n").message.contains('\u{1b}'));
    }

    #[test]
    fn a_change_without_a_clear_answer_says_it_may_have_happened() {
        let r = |out: &str, code| change_result("kubectl x", out, code, false);
        let cut = r("", None);
        assert!(!cut.ok && may_have_happened(&cut));
        let hint = cut.hint.unwrap_or_default();
        assert!(hint.contains("may still have gone through"), "{hint}");
        for late in [
            "Error from server (Timeout): the server was unable to return a response in the time allotted",
            "Unable to connect to the server: net/http: request canceled (Client.Timeout exceeded while awaiting headers)",
            "Error: context deadline exceeded",
            "Unable to connect to the server: unexpected EOF",
        ] {
            let late = r(late, Some(1));
            assert!(may_have_happened(&late), "{}", late.output);
            assert!(late.hint.unwrap_or_default().contains("may still have"));
        }
        assert!(!may_have_happened(&r(
            "deployment.apps/web restarted",
            Some(0)
        )));
        assert!(!may_have_happened(&r("error: no", Some(1))));
        assert!(!may_have_happened(&r(
            "The connection to the server 10.0.0.1:6443 was refused",
            Some(1)
        )));
    }

    #[test]
    fn container_ports_are_read_as_numbers() {
        let p = pod(
            &head_ready("Running"),
            "S\tmain\tweb\t\"nginx\"\t80/TCP 53/UDP 8443/TCP 80/TCP 0/TCP x/TCP 70000/TCP \n",
        );
        assert_eq!(p.containers[0].ports, [80, 8443]);
    }
}
