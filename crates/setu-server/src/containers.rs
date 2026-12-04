//! Containers: Docker or Podman containers on a server, one container's
//! status, its newest log lines, and the commands that start, stop and
//! restart one.
//!
//! The runtime is one of two fixed words, a container is named by an id or
//! a name that passed [`check_container`] (Docker's own name rule, which
//! leaves out every character a shell treats specially) and a line count
//! is clamped. The list and status commands use fixed `--format` templates
//! that name only the fields Setu shows: a container's environment and
//! command line are **never** read, because they often hold passwords.

use crate::services::{ActionResult, ServiceLogs};
use crate::{field, plain_text, tail};
use serde::Serialize;

/// Output kept from the list command.
pub const MAX_LIST_OUTPUT: usize = 1024 * 1024;
/// Output kept from the status command.
pub const MAX_DETAILS_OUTPUT: usize = 64 * 1024;
/// Log text kept (the newest lines).
pub const MAX_LOG_OUTPUT: usize = 512 * 1024;
/// Output kept from a change.
pub const MAX_ACTION_OUTPUT: usize = 16 * 1024;
/// Most containers listed.
pub const MAX_CONTAINERS: usize = 1000;
/// Fewest and most log lines asked for.
pub const LOG_LINES: (u32, u32) = (50, 5000);
/// Longest container name or id accepted.
const MAX_NAME: usize = 128;
const MAX_IMAGE: usize = 200;
const MAX_STATUS: usize = 80;
const MAX_PORTS: usize = 300;
const MAX_TEXT: usize = 600;

/// The `ps` template: tab-separated, only the fields shown, then the
/// Compose project and service labels (by name: other labels can hold
/// secrets). Docker reads a label with `.Label`, Podman with `index .Labels`.
const LIST_FORMAT: &str = r#"{{.ID}}{{"\t"}}{{.Names}}{{"\t"}}{{.Image}}{{"\t"}}{{.State}}{{"\t"}}{{.Status}}{{"\t"}}{{.Ports}}{{"\t"}}{{.CreatedAt}}{{"\t"}}{{.Label "com.docker.compose.project"}}{{"\t"}}{{.Label "com.docker.compose.service"}}"#;
const PODMAN_LIST_FORMAT: &str = r#"{{.ID}}{{"\t"}}{{.Names}}{{"\t"}}{{.Image}}{{"\t"}}{{.State}}{{"\t"}}{{.Status}}{{"\t"}}{{.Ports}}{{"\t"}}{{.CreatedAt}}{{"\t"}}{{index .Labels "com.docker.compose.project"}}{{"\t"}}{{index .Labels "com.docker.compose.service"}}"#;
/// Fields in a list line.
const LIST_FIELDS: usize = 9;
/// Longest Compose project or service name kept.
const MAX_LABEL: usize = 128;

/// The `inspect` template: one `key=value` per line. Free-text fields
/// (labels, networks, mounts) come last, and the first line for a key
/// wins, so text inside them cannot stand in for an earlier field. No
/// `Config.Env`, `Config.Cmd`, `Args` or `Path`.
const DETAILS_FORMAT: &str = "id={{.Id}}
name={{.Name}}
image={{.Config.Image}}
state={{.State.Status}}
started={{.State.StartedAt}}
finished={{.State.FinishedAt}}
exit={{.State.ExitCode}}
oom={{.State.OOMKilled}}
restarts={{.RestartCount}}
policy={{.HostConfig.RestartPolicy.Name}}
project={{index .Config.Labels \"com.docker.compose.project\"}}
service={{index .Config.Labels \"com.docker.compose.service\"}}
networks={{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}
mounts={{range .Mounts}}{{.Source}} -> {{.Destination}}; {{end}}";

/// A container runtime Setu knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Runtime {
    Docker,
    Podman,
}

impl Runtime {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "docker" => Ok(Runtime::Docker),
            "podman" => Ok(Runtime::Podman),
            _ => Err(format!(
                "{:?} is not a container runtime Setu knows",
                field(s, 20)
            )),
        }
    }

    /// The program run on the server.
    pub fn binary(self) -> &'static str {
        match self {
            Runtime::Docker => "docker",
            Runtime::Podman => "podman",
        }
    }
}

pub(crate) fn sudo(use_sudo: bool) -> &'static str {
    // -n: fail at once instead of asking for a password Setu would never send.
    if use_sudo {
        "sudo -n "
    } else {
        ""
    }
}

/// Checks a container id or name the way Docker does: a letter or digit,
/// then letters, digits, `_`, `.` and `-`. A leading `/` (how `inspect`
/// writes names) is dropped. Returns the name.
pub fn check_container(name: &str) -> Result<&str, String> {
    let t = name.trim();
    let t = t.strip_prefix('/').unwrap_or(t);
    let ok = !t.is_empty()
        && t.len() <= MAX_NAME
        && t.starts_with(|c: char| c.is_ascii_alphanumeric())
        && t.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
    if ok {
        Ok(t)
    } else {
        Err(format!(
            "{:?} is not a container name or id",
            field(name, 80)
        ))
    }
}

/// Finds the runtime (Docker first, then Podman) and lists every
/// container, running or not. Takes no input but the sudo choice.
pub fn list_command(use_sudo: bool) -> String {
    format!(
        "export LC_ALL=C; \
if command -v docker >/dev/null 2>&1; then r=docker; \
elif command -v podman >/dev/null 2>&1; then r=podman; \
else echo @@none; exit 0; fi; \
echo \"@@runtime $r\"; \
if [ \"$r\" = podman ]; then f='{PODMAN_LIST_FORMAT}'; else f='{LIST_FORMAT}'; fi; \
{}\"$r\" ps -a --no-trunc --format \"$f\" 2>&1 | head -n {}",
        sudo(use_sudo),
        MAX_CONTAINERS + 1
    )
}

/// One container, as listed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    /// The full id.
    pub id: String,
    pub name: String,
    pub image: String,
    /// running, exited, paused, restarting, created, removing or dead.
    pub state: String,
    /// The runtime's own words, like "Up 2 hours (healthy)".
    pub status: String,
    /// healthy, unhealthy or starting, when the image has a health check.
    pub health: Option<String>,
    pub ports: String,
    pub created: String,
    /// The Compose project it belongs to, if any.
    pub project: Option<String>,
    /// Its Compose service, if any.
    pub service: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerList {
    /// "docker" or "podman"; none when the server has neither.
    pub runtime: Option<String>,
    pub containers: Vec<Container>,
    pub truncated: bool,
}

const STATES: [&str; 7] = [
    "running",
    "exited",
    "paused",
    "restarting",
    "created",
    "removing",
    "dead",
];

/// The state word, from the runtime's `State` or, for older Podman that
/// writes a sentence there, from the status text.
fn state_of(state: &str, status: &str) -> String {
    let s = state.trim().to_ascii_lowercase();
    if STATES.contains(&s.as_str()) {
        return s;
    }
    let st = status.trim().to_ascii_lowercase();
    let st = if st.is_empty() { s } else { st };
    if st.starts_with("up") {
        if st.contains("(paused)") {
            "paused"
        } else {
            "running"
        }
    } else if st.starts_with("exited") {
        "exited"
    } else if st.starts_with("created") {
        "created"
    } else if st.starts_with("restarting") {
        "restarting"
    } else if st.starts_with("removal") || st.starts_with("removing") {
        "removing"
    } else if st.starts_with("dead") {
        "dead"
    } else {
        "unknown"
    }
    .to_string()
}

/// The health from the status text: "(healthy)", "(unhealthy)",
/// "(health: starting)".
fn health_of(status: &str) -> Option<String> {
    let s = status.to_ascii_lowercase();
    if s.contains("(unhealthy)") {
        Some("unhealthy".into())
    } else if s.contains("(healthy)") {
        Some("healthy".into())
    } else if s.contains("(health: starting)") || s.contains("(starting)") {
        Some("starting".into())
    } else {
        None
    }
}

/// A Compose label as shown: one line, no control characters, capped;
/// none when empty or `<no value>` (a missing label in a Go template).
fn label(s: &str) -> Option<String> {
    let t = field(s, MAX_LABEL);
    (!t.is_empty() && t != "<no value>").then_some(t)
}

/// Reads the output of [`list_command`].
pub fn parse_list(output: &str, use_sudo: bool) -> Result<ContainerList, String> {
    let mut runtime = None;
    let mut containers = Vec::new();
    let mut truncated = false;
    let mut other = String::new();
    for line in output.lines() {
        if line.trim() == "@@none" {
            return Ok(ContainerList {
                runtime: None,
                containers: Vec::new(),
                truncated: false,
            });
        }
        if let Some(r) = line.strip_prefix("@@runtime ") {
            runtime = Runtime::parse(r.trim())
                .ok()
                .map(|r| r.binary().to_string());
            continue;
        }
        // The last field takes any extra tabs, so a label holding one
        // cannot move the fields before it.
        let parts: Vec<&str> = line.splitn(LIST_FIELDS, '\t').collect();
        if parts.len() != LIST_FIELDS {
            if other.len() < MAX_TEXT {
                other.push_str(line);
                other.push('\n');
            }
            continue;
        }
        let Ok(name) = check_container(parts[1].split(',').next().unwrap_or_default()) else {
            continue;
        };
        let Ok(id) = check_container(parts[0]) else {
            continue;
        };
        if containers.len() >= MAX_CONTAINERS {
            truncated = true;
            continue;
        }
        let status = field(parts[4], MAX_STATUS);
        containers.push(Container {
            id: id.to_string(),
            name: name.to_string(),
            image: field(parts[2], MAX_IMAGE),
            state: state_of(&field(parts[3], 20), &status),
            health: health_of(&status),
            status,
            ports: field(parts[5], MAX_PORTS),
            created: field(parts[6], 40),
            project: label(parts[7]),
            service: label(parts[8]),
        });
    }
    if runtime.is_none() {
        return Err(if other.trim().is_empty() {
            "the server did not answer the container list".into()
        } else {
            format!("could not list containers: {}", field(&other, 200))
        });
    }
    if containers.is_empty() && !other.trim().is_empty() {
        let said = field(&other, 300);
        return Err(match explain(&said, use_sudo) {
            Some(hint) => format!("{hint} ({said})"),
            None => format!("could not list containers: {said}"),
        });
    }
    Ok(ContainerList {
        runtime,
        containers,
        truncated,
    })
}

/// The `stats` template: id, CPU, memory used / limit, memory share.
const STATS_FORMAT: &str =
    r#"{{.ID}}{{"\t"}}{{.CPUPerc}}{{"\t"}}{{.MemUsage}}{{"\t"}}{{.MemPerc}}"#;
/// Output kept from the stats command.
pub const MAX_STATS_OUTPUT: usize = 256 * 1024;

/// Reads CPU and memory of every running container once (`--no-stream`).
/// Read-only; the template names nothing but the numbers shown.
pub fn stats_command(runtime: Runtime, use_sudo: bool) -> String {
    format!(
        "export LC_ALL=C; {}{} stats --no-stream --format '{STATS_FORMAT}' 2>&1",
        sudo(use_sudo),
        runtime.binary()
    )
}

/// One running container's CPU and memory.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerStat {
    /// The id as the runtime prints it in `stats` (often the short id).
    pub id: String,
    /// CPU, in percent of one core (can pass 100 on several cores).
    pub cpu: f64,
    /// Memory used, in bytes.
    pub mem_used: u64,
    /// Memory limit, in bytes (the host's memory when there is no limit).
    pub mem_limit: u64,
    pub mem_percent: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerStats {
    pub stats: Vec<ContainerStat>,
    pub truncated: bool,
}

/// "0.15%" as a number, never below 0.
fn percent(s: &str) -> Option<f64> {
    let n: f64 = s.trim().strip_suffix('%')?.trim().parse().ok()?;
    n.is_finite().then_some(n.max(0.0))
}

/// "12.5MiB" or "12.5MB" (Podman writes decimal units) in bytes.
fn bytes(s: &str) -> Option<u64> {
    let t = s.trim();
    let split = t
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(t.len());
    let (num, unit) = t.split_at(split);
    let n: f64 = num.parse().ok()?;
    let scale: f64 = match unit.trim() {
        "B" => 1.0,
        "kB" | "KB" => 1e3,
        "KiB" => 1024.0,
        "MB" => 1e6,
        "MiB" => 1024.0 * 1024.0,
        "GB" => 1e9,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        "TB" => 1e12,
        "TiB" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    let v = n * scale;
    (v.is_finite() && v >= 0.0).then_some(v as u64)
}

/// Reads the output of [`stats_command`]. A row whose numbers don't read
/// (a container that just stopped prints `--`) is left out.
pub fn parse_stats(output: &str, use_sudo: bool) -> Result<ContainerStats, String> {
    let mut stats = Vec::new();
    let mut truncated = false;
    let mut other = String::new();
    for line in output.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() != 4 {
            if other.len() < MAX_TEXT && !line.trim().is_empty() {
                other.push_str(line);
                other.push('\n');
            }
            continue;
        }
        let id = parts[0].trim();
        if !(12..=64).contains(&id.len()) || !id.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let Some((used, limit)) = parts[2].split_once('/') else {
            continue;
        };
        let (Some(cpu), Some(mem_used), Some(mem_limit), Some(mem_percent)) = (
            percent(parts[1]),
            bytes(used),
            bytes(limit),
            percent(parts[3]),
        ) else {
            continue;
        };
        if stats.len() >= MAX_CONTAINERS {
            truncated = true;
            continue;
        }
        stats.push(ContainerStat {
            id: id.to_ascii_lowercase(),
            cpu,
            mem_used,
            mem_limit,
            mem_percent,
        });
    }
    if stats.is_empty() && !other.trim().is_empty() {
        let said = field(&other, 300);
        return Err(match explain(&said, use_sudo) {
            Some(hint) => format!("{hint} ({said})"),
            None => format!("could not read container stats: {said}"),
        });
    }
    Ok(ContainerStats { stats, truncated })
}

/// The command that reads one container's status.
pub fn details_command(
    runtime: Runtime,
    container: &str,
    use_sudo: bool,
) -> Result<String, String> {
    let c = check_container(container)?;
    Ok(format!(
        "export LC_ALL=C; {}{} inspect --type container --format '{DETAILS_FORMAT}' {c} 2>&1",
        sudo(use_sudo),
        runtime.binary()
    ))
}

/// One container's status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerDetails {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub started: Option<String>,
    pub finished: Option<String>,
    pub exit_code: Option<i64>,
    /// Stopped because it ran out of memory.
    pub oom_killed: bool,
    pub restarts: Option<u64>,
    pub restart_policy: Option<String>,
    /// The Docker Compose project and service it belongs to, if any.
    pub project: Option<String>,
    pub service: Option<String>,
    pub networks: Vec<String>,
    pub mounts: Vec<String>,
}

/// A time as the runtime writes it, or none for the zero time it uses
/// for "never".
fn time_of(s: &str) -> Option<String> {
    let t = field(s, 40);
    if t.is_empty() || t.starts_with("0001-01-01") {
        return None;
    }
    // 2026-12-03T10:04:58.403332739Z → 2026-12-03 10:04:58 UTC
    let b = t.as_bytes();
    if t.len() >= 19 && t.is_char_boundary(19) && b.get(10) == Some(&b'T') && t.ends_with('Z') {
        return Some(format!("{} {} UTC", &t[..10], &t[11..19]));
    }
    Some(t)
}

fn some(s: String) -> Option<String> {
    if s.is_empty() || s == "<no value>" {
        None
    } else {
        Some(s)
    }
}

/// Reads the output of [`details_command`] for `container`.
pub fn parse_details(container: &str, output: &str) -> Result<ContainerDetails, String> {
    let mut values: Vec<(&str, &str)> = Vec::new();
    for line in output.lines() {
        if let Some((k, v)) = line.split_once('=') {
            if !values.iter().any(|(key, _)| *key == k) {
                values.push((k, v));
            }
        }
    }
    let get = |k: &str| {
        values
            .iter()
            .find(|(key, _)| *key == k)
            .map_or("", |(_, v)| *v)
    };
    let id = get("id").trim();
    if check_container(id).is_err() {
        let said = field(output, 300);
        return Err(match explain(&said, false) {
            Some(hint) => format!("{hint} ({said})"),
            None if said.is_empty() => format!("{container} sent back no status"),
            None => format!("could not read {container}: {said}"),
        });
    }
    let name = check_container(get("name"))
        .unwrap_or(container)
        .to_string();
    let list = |k: &str, sep: char, max: usize| -> Vec<String> {
        get(k)
            .split(sep)
            .map(|s| field(s, max))
            .filter(|s| !s.is_empty())
            .take(50)
            .collect()
    };
    let state = field(get("state"), 20);
    Ok(ContainerDetails {
        id: id.to_string(),
        name,
        image: field(get("image"), MAX_IMAGE),
        state: state_of(&state, ""),
        started: time_of(get("started")),
        finished: time_of(get("finished")),
        exit_code: get("exit").trim().parse().ok(),
        oom_killed: get("oom").trim() == "true",
        restarts: get("restarts").trim().parse().ok(),
        restart_policy: some(field(get("policy"), 40)),
        project: some(field(get("project"), 100)),
        service: some(field(get("service"), 100)),
        networks: list("networks", ' ', 100),
        mounts: list("mounts", ';', 300),
    })
}

/// The command that reads a container's newest log lines (its output and
/// errors together). `lines` is clamped to [`LOG_LINES`].
pub fn logs_command(
    runtime: Runtime,
    container: &str,
    lines: u32,
    use_sudo: bool,
) -> Result<String, String> {
    let c = check_container(container)?;
    let lines = lines.clamp(LOG_LINES.0, LOG_LINES.1);
    Ok(format!(
        "export LC_ALL=C; {}{} logs --tail {lines} --timestamps {c} 2>&1",
        sudo(use_sudo),
        runtime.binary()
    ))
}

/// Cleans log output for the window. `command` is shown beside it.
pub fn clean_logs(output: &str, command: &str) -> ServiceLogs {
    let (text, truncated) = tail(&plain_text(output), MAX_LOG_OUTPUT);
    ServiceLogs {
        text,
        truncated,
        command: shown(command),
    }
}

/// A command as a person would type it: no environment prefix, no `2>&1`.
pub fn shown(command: &str) -> String {
    command
        .strip_prefix("export LC_ALL=C; ")
        .unwrap_or(command)
        .trim_end_matches(" 2>&1")
        .to_string()
}

/// A change to a container.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContainerAction {
    Start,
    Stop,
    Restart,
}

impl ContainerAction {
    pub const ALL: [ContainerAction; 3] = [
        ContainerAction::Start,
        ContainerAction::Stop,
        ContainerAction::Restart,
    ];

    pub fn verb(self) -> &'static str {
        match self {
            ContainerAction::Start => "start",
            ContainerAction::Stop => "stop",
            ContainerAction::Restart => "restart",
        }
    }

    pub fn parse(verb: &str) -> Result<Self, String> {
        Self::ALL
            .into_iter()
            .find(|a| a.verb() == verb)
            .ok_or_else(|| {
                format!(
                    "{:?} is not something Setu can do to a container",
                    field(verb, 20)
                )
            })
    }
}

/// The exact command for a change, as shown before it runs and as run
/// after the person agrees.
pub fn action_command(
    action: ContainerAction,
    runtime: Runtime,
    container: &str,
    use_sudo: bool,
) -> Result<String, String> {
    let c = check_container(container)?;
    Ok(format!(
        "{}{} {} {c}",
        sudo(use_sudo),
        runtime.binary(),
        action.verb()
    ))
}

/// Shells Setu opens inside a container: `sh` is in nearly every image
/// that has a shell at all.
pub const SHELLS: [&str; 3] = ["sh", "bash", "ash"];

/// The command that opens a shell inside a running container, run in a
/// PTY. The shell must be one of [`SHELLS`] and the name passes
/// [`check_container`]; `--` ends the options before the name.
pub fn shell_command(
    runtime: Runtime,
    container: &str,
    shell: &str,
    use_sudo: bool,
) -> Result<String, String> {
    let c = check_container(container)?;
    let shell = SHELLS
        .into_iter()
        .find(|s| *s == shell)
        .ok_or_else(|| format!("{:?} is not a shell Setu opens", field(shell, 20)))?;
    Ok(format!(
        "{}{} exec -it -- {c} {shell}",
        sudo(use_sudo),
        runtime.binary()
    ))
}

/// What a change did.
pub fn action_result(
    command: String,
    output: &str,
    code: Option<u32>,
    use_sudo: bool,
) -> ActionResult {
    let (output, _) = tail(plain_text(output).trim(), MAX_ACTION_OUTPUT);
    let ok = code == Some(0);
    let hint = if ok { None } else { explain(&output, use_sudo) };
    ActionResult {
        command,
        ok,
        code,
        output,
        hint,
    }
}

/// Puts common container failures in plain words.
pub fn explain(output: &str, use_sudo: bool) -> Option<String> {
    let lower = output.to_ascii_lowercase();
    if lower.contains("a password is required") || lower.contains("a terminal is required") {
        return Some(
            "sudo wants a password on this server. Setu never types passwords into sudo: allow docker or podman without a password for your user (NOPASSWD in sudoers), or run it in a terminal."
                .into(),
        );
    }
    if lower.contains("is not in the sudoers") || lower.contains("not allowed to execute") {
        return Some("Your user may not run this with sudo on this server.".into());
    }
    if lower.contains("permission denied") && (lower.contains("docker") || lower.contains("socket"))
    {
        return Some(if use_sudo {
            "The container runtime refused even with sudo.".into()
        } else {
            "Your user may not talk to Docker on this server. Turn on \"Use sudo\", or add your user to the docker group.".into()
        });
    }
    if lower.contains("cannot connect to the docker daemon")
        || lower.contains("is the docker daemon running")
        || (lower.contains("failed to connect to the docker api")
            && lower.contains("daemon is running"))
    {
        return Some("Docker is installed but not running on this server.".into());
    }
    if lower.contains("no such container") || lower.contains("no container with name or id") {
        return Some(
            "This container is gone (it was removed since the list was read). Read the list again."
                .into(),
        );
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID1: &str = "3f4a9c1e2b7d8a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f";
    const ID2: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn row(id: &str, name: &str, image: &str, state: &str, status: &str, ports: &str) -> String {
        format!(
            "{id}\t{name}\t{image}\t{state}\t{status}\t{ports}\t2026-12-03 09:00:00 +0000 UTC\t\t\n"
        )
    }

    #[test]
    fn the_list_is_read() {
        let out = format!(
            "@@runtime docker\n{}{}{}",
            row(
                ID1,
                "web",
                "nginx:1.27",
                "running",
                "Up 2 hours (healthy)",
                "0.0.0.0:8080->80/tcp"
            ),
            row(
                ID2,
                "db",
                "postgres:16",
                "exited",
                "Exited (1) 5 minutes ago",
                ""
            ),
            row("bbbbbbbbbbbb", "\u{1b}[31mevil", "x", "running", "Up", ""),
        );
        let list = parse_list(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(list.runtime.as_deref(), Some("docker"));
        // A name that is not a container name is left out.
        assert_eq!(list.containers.len(), 2);
        let web = &list.containers[0];
        assert_eq!(
            (web.name.as_str(), web.image.as_str()),
            ("web", "nginx:1.27")
        );
        assert_eq!(web.state, "running");
        assert_eq!(web.health.as_deref(), Some("healthy"));
        assert_eq!(web.ports, "0.0.0.0:8080->80/tcp");
        assert_eq!(list.containers[1].state, "exited");
        assert_eq!(list.containers[1].health, None);
        assert!(!list.truncated);
    }

    #[test]
    fn compose_labels_are_read() {
        let line = |project: &str, service: &str| {
            format!("{ID1}\tshop-web-1\tnginx\trunning\tUp\t\t2026-12-03 09:00:00 +0000 UTC\t{project}\t{service}\n")
        };
        let read = |l: String| {
            parse_list(&format!("@@runtime docker\n{l}"), false)
                .unwrap_or_else(|e| panic!("{e}"))
                .containers
        };
        let c = read(line("shop", "web"));
        assert_eq!(c[0].project.as_deref(), Some("shop"));
        assert_eq!(c[0].service.as_deref(), Some("web"));
        let c = read(line("", "<no value>"));
        assert_eq!((c[0].project.clone(), c[0].service.clone()), (None, None));
        let c = read(line(&"p".repeat(300), "web"));
        assert_eq!(c[0].project.as_ref().map(|p| p.chars().count()), Some(128));
        // A tab or escape inside the last label keeps the row and its fields.
        let c = read(line("shop", "a\tb\u{1b}[31m"));
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].name, "shop-web-1");
        assert_eq!(c[0].service.as_deref(), Some("a b"));
        // Each runtime gets its own template; neither reads every label.
        let cmd = list_command(false);
        assert!(cmd.contains(r#"{{.Label "com.docker.compose.project"}}"#));
        assert!(cmd.contains(r#"{{index .Labels "com.docker.compose.project"}}"#));
    }

    #[test]
    fn stats_are_read() {
        let out = format!(
            "{}\t0.15%\t12.5MiB / 1.944GiB\t0.63%\n{}\t101.20%\t12.5MB / 2.08GB\t0.60%\n",
            &ID1[..12],
            &ID2[..12]
        );
        let s = parse_stats(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(s.stats.len(), 2);
        let a = &s.stats[0];
        assert_eq!(a.id, &ID1[..12]);
        assert!((a.cpu - 0.15).abs() < 1e-9);
        assert_eq!(a.mem_used, 13_107_200);
        assert_eq!(a.mem_limit, (1.944 * 1024.0 * 1024.0 * 1024.0) as u64);
        assert!((a.mem_percent - 0.63).abs() < 1e-9);
        // Podman writes decimal units.
        let b = &s.stats[1];
        assert_eq!((b.mem_used, b.mem_limit), (12_500_000, 2_080_000_000));
        assert!((b.cpu - 101.2).abs() < 1e-9);
        assert!(!s.truncated);
    }

    #[test]
    fn stats_rows_that_do_not_parse_are_dropped() {
        let out = format!(
            "{id}\t--\t-- / --\t--\n{id}\t1%\t5MiB\n{id}\tx%\t1MiB / 2MiB\t1%\nnot-hex!\t1%\t1MiB / 2MiB\t1%\n{id}\t-3%\t1MiB / 2MiB\t50%\n",
            id = &ID1[..12]
        );
        let s = parse_stats(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(s.stats.len(), 1);
        assert_eq!(s.stats[0].cpu, 0.0);
        // Nothing running is not an error.
        assert!(parse_stats("", false).is_ok_and(|s| s.stats.is_empty()));
    }

    #[test]
    fn stats_are_capped_and_problems_explained() {
        let mut out = String::new();
        for i in 0..MAX_CONTAINERS + 2 {
            out.push_str(&format!("{i:012x}\t1%\t1MiB / 2MiB\t50%\n"));
        }
        let s = parse_stats(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(s.stats.len(), MAX_CONTAINERS);
        assert!(s.truncated);
        let e = parse_stats("permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock\n", false).err().unwrap_or_default();
        assert!(e.contains("Use sudo"), "{e}");
    }

    #[test]
    fn stats_command_is_exact() {
        assert_eq!(
            stats_command(Runtime::Docker, false),
            r#"export LC_ALL=C; docker stats --no-stream --format '{{.ID}}{{"\t"}}{{.CPUPerc}}{{"\t"}}{{.MemUsage}}{{"\t"}}{{.MemPerc}}' 2>&1"#
        );
        assert!(stats_command(Runtime::Podman, true).contains("sudo -n podman stats --no-stream"));
        for f in [".Env", ".Cmd", ".Args", ".Command", ".Labels"] {
            assert!(!stats_command(Runtime::Docker, false).contains(f));
        }
    }

    #[test]
    fn older_podman_states_and_health_are_read() {
        assert_eq!(state_of("Up 3 minutes ago", "Up 3 minutes ago"), "running");
        assert_eq!(state_of("", "Up 3 minutes (Paused)"), "paused");
        assert_eq!(state_of("", "Exited (0) 1 hour ago"), "exited");
        assert_eq!(state_of("", "Created"), "created");
        assert_eq!(state_of("weird", ""), "unknown");
        assert_eq!(
            health_of("Up 1 minute (unhealthy)").as_deref(),
            Some("unhealthy")
        );
        assert_eq!(
            health_of("Up 5 seconds (health: starting)").as_deref(),
            Some("starting")
        );
    }

    #[test]
    fn no_runtime_and_no_containers_are_not_errors() {
        let none = parse_list("@@none\n", false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(none.runtime, None);
        let empty = parse_list("@@runtime podman\n", false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(empty.runtime.as_deref(), Some("podman"));
        assert!(empty.containers.is_empty());
    }

    #[test]
    fn daemon_permission_is_explained() {
        let out = "@@runtime docker\npermission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock\n";
        let e = parse_list(out, false).err().unwrap_or_default();
        assert!(e.contains("Use sudo"), "{e}");
        let e = parse_list("@@runtime docker\nCannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n", false).err().unwrap_or_default();
        assert!(e.contains("not running"), "{e}");
        // Docker 29 words it differently.
        let e = parse_list("@@runtime docker\nfailed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running: dial unix /var/run/docker.sock: connect: no such file or directory\n", false).err().unwrap_or_default();
        assert!(e.contains("not running"), "{e}");
        assert!(parse_list("", false).is_err());
    }

    #[test]
    fn the_list_is_capped() {
        let mut out = String::from("@@runtime docker\n");
        for i in 0..MAX_CONTAINERS + 3 {
            out.push_str(&row(
                &format!("{i:012x}"),
                &format!("c{i}"),
                "img",
                "running",
                "Up",
                "",
            ));
        }
        let list = parse_list(&out, false).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(list.containers.len(), MAX_CONTAINERS);
        assert!(list.truncated);
    }

    #[test]
    fn container_names_are_checked() {
        for good in ["web", "my_app-1.x", "abc123def456", ID1, "/web"] {
            assert!(check_container(good).is_ok(), "{good}");
        }
        assert_eq!(check_container("/web"), Ok("web"));
        for bad in [
            "",
            "-x",
            ".x",
            "_x",
            "web; reboot",
            "a b",
            "$(id)",
            "`id`",
            "a'b",
            "a\nb",
            &"a".repeat(129),
        ] {
            assert!(check_container(bad).is_err(), "{bad:?}");
        }
        assert!(Runtime::parse("docker; reboot").is_err());
        assert!(ContainerAction::parse("rm").is_err());
        assert!(ContainerAction::parse("kill").is_err());
    }

    #[test]
    fn commands_are_exact() {
        assert_eq!(
            action_command(ContainerAction::Stop, Runtime::Docker, "web", false).as_deref(),
            Ok("docker stop web")
        );
        assert_eq!(
            action_command(ContainerAction::Restart, Runtime::Podman, "web", true).as_deref(),
            Ok("sudo -n podman restart web")
        );
        assert!(action_command(ContainerAction::Start, Runtime::Docker, "web;id", false).is_err());
        assert_eq!(
            logs_command(Runtime::Docker, "web", 200, false).as_deref(),
            Ok("export LC_ALL=C; docker logs --tail 200 --timestamps web 2>&1")
        );
        assert_eq!(
            logs_command(Runtime::Docker, "web", 1, false)
                .map(|c| shown(&c))
                .as_deref(),
            Ok("docker logs --tail 50 --timestamps web")
        );
        assert!(logs_command(Runtime::Podman, "web", 99_999, true)
            .is_ok_and(|c| c.contains("sudo -n podman logs --tail 5000 ")));
        let list = list_command(true);
        assert!(list.contains("sudo -n \"$r\" ps -a"));
        assert!(!list_command(false).contains("sudo"));
    }

    #[test]
    fn shell_commands_are_exact_and_checked() {
        assert_eq!(
            shell_command(Runtime::Docker, "web", "sh", false).as_deref(),
            Ok("docker exec -it -- web sh")
        );
        assert_eq!(
            shell_command(Runtime::Podman, "/db", "bash", true).as_deref(),
            Ok("sudo -n podman exec -it -- db bash")
        );
        for bad_shell in ["zsh", "sh -c id", "/bin/sh", "sh;id", ""] {
            assert!(
                shell_command(Runtime::Docker, "web", bad_shell, false).is_err(),
                "{bad_shell:?}"
            );
        }
        for bad in ["web;id", "-u root", "$(id)", "a b"] {
            assert!(
                shell_command(Runtime::Docker, bad, "sh", false).is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn secrets_are_never_read() {
        let d = details_command(Runtime::Docker, "web", false).unwrap_or_default();
        for cmd in [d.as_str(), &list_command(false)] {
            for f in [
                ".Env",
                ".Cmd",
                ".Args",
                ".Path",
                ".Command",
                ".Labels}}",
                "{{json",
            ] {
                assert!(!cmd.contains(f), "{f} in {cmd}");
            }
        }
    }

    #[test]
    fn details_are_read() {
        let out = format!(
            "id={ID1}\nname=/web\nimage=nginx:1.27\nstate=exited\nstarted=2026-12-03T08:00:00.1Z\nfinished=0001-01-01T00:00:00Z\nexit=137\noom=true\nrestarts=4\npolicy=unless-stopped\nproject=shop\nservice=web\nnetworks=shop_default bridge \nmounts=/srv/www -> /usr/share/nginx/html; /data -> /data\nexit=0\n"
        );
        let d = parse_details("web", &out).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(d.name, "web");
        assert_eq!(d.state, "exited");
        // The first line for a key wins.
        assert_eq!(d.exit_code, Some(137));
        assert!(d.oom_killed);
        assert_eq!(d.finished, None);
        assert_eq!(d.started.as_deref(), Some("2026-12-03 08:00:00 UTC"));
        assert_eq!(d.restarts, Some(4));
        assert_eq!(d.restart_policy.as_deref(), Some("unless-stopped"));
        assert_eq!(d.project.as_deref(), Some("shop"));
        assert_eq!(d.networks, vec!["shop_default", "bridge"]);
        assert_eq!(
            d.mounts,
            vec!["/srv/www -> /usr/share/nginx/html", "/data -> /data"]
        );
        let plain = parse_details(
            "x",
            &format!("id={ID2}\nname=/x\nproject=<no value>\npolicy=\n"),
        )
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((plain.project, plain.restart_policy), (None, None));
    }

    #[test]
    fn a_missing_container_is_explained() {
        let e = parse_details("web", "Error: No such container: web\n")
            .err()
            .unwrap_or_default();
        assert!(e.contains("gone"), "{e}");
        let r = action_result(
            "docker start web".into(),
            "Error response from daemon: No such container: web",
            Some(1),
            false,
        );
        assert!(!r.ok);
        assert!(r.hint.is_some_and(|h| h.contains("gone")));
        let ok = action_result("docker start web".into(), "web\n", Some(0), false);
        assert!(ok.ok && ok.hint.is_none());
    }

    #[test]
    fn logs_are_cleaned() {
        let l = clean_logs(
            "a\u{1b}[31mred\u{1b}[0m\r\nb\n",
            "export LC_ALL=C; docker logs --tail 50 --timestamps web 2>&1",
        );
        assert_eq!(l.text, "ared\nb\n");
        assert_eq!(l.command, "docker logs --tail 50 --timestamps web");
    }
}
