//! Server management: a saved host's systemd services, their status and
//! logs, and changes to them (start, stop, restart, reload, enable,
//! disable); its Docker or Podman containers, their status and logs, and
//! starting, stopping and restarting one; its processes, and stopping one;
//! and its disk usage.
//!
//! Every command run on the server is built in `setu_server` from a checked
//! unit name, process id or folder; the window never sends command text. A
//! change is two steps: `server_service_command` (or
//! `server_process_command`) returns the exact command for the window to
//! show, and once the person agrees `server_service_action` (or
//! `server_process_signal`) builds the same command again from the same
//! inputs, asks the build's command policy, runs it and records it in the
//! audit trail (`server.change`, the command, never its output).
//!
//! Logins never prompt, like tunnels and monitoring. One connection per
//! host is kept for a few minutes so moving between services is quick.
//! `sudo` is only ever run with `-n`: Setu never types a password into it.

use crate::hosts::Hosts;
use crate::ssh::{
    check_access, connect_client, open_terminal, user_or_local, ConnectRequest, Login, ShellError,
};
use crate::terminals::Terminals;
use crate::vault::VaultState;
use setu_core::extend::{
    AuditAction, AuditEvent, AuditOutcome, CommandCheck, CommandOrigin, Extensions, PolicyDecision,
};
use setu_hosts::Host;
use setu_server::containers::{
    self, ContainerAction, ContainerDetails, ContainerList, ContainerStats, Runtime,
};
use setu_server::disk::{self, Filesystem, FolderSizes};
use setu_server::images::{self, ImageAction, ImageList};
use setu_server::keys::{self, KeyList, NewKey};
use setu_server::processes::{self, ProcessList, Signal};
use setu_server::services::{
    self, ActionResult, LogLevel, ServiceAction, ServiceDetails, ServiceList, ServiceLogs,
};
use setu_ssh::sftp::{Change, EntryKind, Sftp};
use setu_ssh::{SshClient, SshError};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::sync::Mutex;

/// A kept connection is closed after this long unused.
const IDLE: Duration = Duration::from_secs(5 * 60);
/// Most connections kept at once.
const MAX_KEPT: usize = 8;
/// Longest a read (list, status, logs) may take.
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(30);

/// What a command that ran past its timeout says.
pub(crate) fn too_slow(host: &str) -> String {
    format!("{host} took too long to answer")
}
/// Longest a change may take: systemd waits for a service to start.
pub(crate) const ACTION_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Default)]
pub struct ServerSessions {
    kept: Mutex<HashMap<String, (Arc<SshClient>, Instant)>>,
}

pub(crate) fn saved_host(hosts: &Hosts, name: &str) -> Result<Host, String> {
    hosts
        .inventory()?
        .hosts
        .into_iter()
        .find(|h| h.name == name)
        .ok_or_else(|| format!("{name:?} is not a saved host"))
}

impl ServerSessions {
    /// A connection to `host`: the kept one if it is still open, else a new
    /// login (asking the access policy first).
    async fn client(
        &self,
        host: &Host,
        vault: &VaultState,
        extensions: &Extensions,
        fresh: bool,
    ) -> Result<Arc<SshClient>, String> {
        let mut kept = self.kept.lock().await;
        let now = Instant::now();
        kept.retain(|name, (client, used)| {
            let keep = !client.is_closed()
                && now.duration_since(*used) < IDLE
                && !(fresh && *name == host.name);
            if !keep {
                let client = Arc::clone(client);
                tauri::async_runtime::spawn(async move {
                    let _ = client.disconnect().await;
                });
            }
            keep
        });
        if let Some((client, used)) = kept.get_mut(&host.name) {
            *used = now;
            return Ok(Arc::clone(client));
        }
        check_access(extensions, Login::for_host(host))
            .await
            .map_err(|e| e.unattended_message())?;
        let (client, _) = connect_client(ConnectRequest::for_host(host), vault)
            .await
            .map_err(|e| e.unattended_message())?;
        let client = Arc::new(client);
        if kept.len() >= MAX_KEPT {
            if let Some(oldest) = kept
                .iter()
                .min_by_key(|(_, (_, used))| *used)
                .map(|(n, _)| n.clone())
            {
                if let Some((c, _)) = kept.remove(&oldest) {
                    tauri::async_runtime::spawn(async move {
                        let _ = c.disconnect().await;
                    });
                }
            }
        }
        kept.insert(host.name.clone(), (Arc::clone(&client), now));
        Ok(client)
    }

    /// An SFTP session on `host`, logging in again once if the kept
    /// connection had dropped.
    async fn sftp(
        &self,
        host: &Host,
        vault: &VaultState,
        extensions: &Extensions,
    ) -> Result<Sftp, String> {
        let mut fresh = false;
        loop {
            let client = self.client(host, vault, extensions, fresh).await?;
            match tokio::time::timeout(READ_TIMEOUT, client.sftp()).await {
                Ok(Ok(sftp)) => return Ok(sftp),
                Ok(Err(_)) if client.is_closed() && !fresh => fresh = true,
                Ok(Err(e)) => return Err(e.to_string()),
                Err(_) => return Err(too_slow(&host.name)),
            }
        }
    }

    /// Runs `command` on `host`, logging in again once if the kept
    /// connection had dropped.
    pub(crate) async fn run(
        &self,
        host: &Host,
        vault: &VaultState,
        extensions: &Extensions,
        command: &str,
        max: usize,
        timeout: Duration,
    ) -> Result<(String, Option<u32>), String> {
        let mut fresh = false;
        loop {
            let client = self.client(host, vault, extensions, fresh).await?;
            match tokio::time::timeout(timeout, client.run_command(command, max)).await {
                Ok(Ok((out, code))) => {
                    return Ok((String::from_utf8_lossy(&out).into_owned(), code))
                }
                Ok(Err(_)) if client.is_closed() && !fresh => fresh = true,
                Ok(Err(e)) => return Err(e.to_string()),
                Err(_) => return Err(too_slow(&host.name)),
            }
        }
    }
}

/// The saved host's services: loaded ones and installed ones.
#[tauri::command]
pub async fn server_services(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
) -> Result<ServiceList, String> {
    let host = saved_host(&hosts, &host)?;
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            services::LIST_COMMAND,
            services::MAX_LIST_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    services::parse_list(&out)
}

/// One service's status.
#[tauri::command]
pub async fn server_service_details(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    unit: String,
    sudo: bool,
) -> Result<ServiceDetails, String> {
    let host = saved_host(&hosts, &host)?;
    let unit = services::check_unit(&unit)?;
    let command = services::details_command(unit, sudo)?;
    let (out, code) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            services::MAX_DETAILS_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    services::parse_details(unit, &out).map_err(|said| match code {
        Some(0) => said,
        _ => services::explain(&said, sudo).unwrap_or(said),
    })
}

/// A service's newest journal lines. `level` is "all", "warnings" or
/// "errors"; `lines` is clamped.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_service_logs(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    unit: String,
    lines: u32,
    level: String,
    sudo: bool,
) -> Result<ServiceLogs, String> {
    let host = saved_host(&hosts, &host)?;
    let command = services::logs_command(&unit, lines, LogLevel::parse(&level), sudo)?;
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            services::MAX_LOG_OUTPUT * 2,
            READ_TIMEOUT,
        )
        .await?;
    // Show the command without the environment prefix, as a person would type it.
    let shown = command
        .split_once("; ")
        .map_or(command.as_str(), |(_, c)| c)
        .trim_end_matches(" 2>&1")
        .to_string();
    Ok(services::clean_logs(&out, shown))
}

/// The exact command a change would run, for the window to show before
/// asking. Nothing is run.
#[tauri::command]
pub fn server_service_command(action: String, unit: String, sudo: bool) -> Result<String, String> {
    services::action_command(ServiceAction::parse(&action)?, &unit, sudo)
}

/// Makes a change the person agreed to. The command is built again here
/// from `action` and `unit`, exactly as `server_service_command` showed it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_service_action(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    action: String,
    unit: String,
    sudo: bool,
) -> Result<ActionResult, String> {
    let host = saved_host(&hosts, &host)?;
    let command = services::action_command(ServiceAction::parse(&action)?, &unit, sudo)?;
    change(
        &sessions,
        &host,
        &vault,
        &extensions,
        command,
        "services",
        sudo,
    )
    .await
}

/// Asks the command policy, runs an approved change and records it.
async fn change(
    sessions: &ServerSessions,
    host: &Host,
    vault: &VaultState,
    extensions: &Extensions,
    command: String,
    tool: &str,
    sudo: bool,
) -> Result<ActionResult, String> {
    let result = match tool {
        "containers" => containers::action_result,
        "images" => images::action_result,
        _ => services::action_result,
    };
    let audit = |outcome: AuditOutcome| {
        extensions.audit(AuditEvent {
            action: AuditAction::ServerChange,
            outcome,
            target: target(host),
            detail: command.clone(),
        });
    };
    let check = CommandCheck {
        host: &host.name,
        command: &command,
        origin: CommandOrigin::Server { tool },
    };
    if let PolicyDecision::Deny { reason } = extensions.check_command(&check) {
        return Err(format!(
            "Your organization's policy does not allow this: {reason}"
        ));
    }
    match sessions
        .run(
            host,
            vault,
            extensions,
            &command,
            services::MAX_ACTION_OUTPUT,
            ACTION_TIMEOUT,
        )
        .await
    {
        Ok((out, code)) => {
            let result = result(command.clone(), &out, code, sudo);
            audit(if result.ok {
                AuditOutcome::Succeeded
            } else {
                AuditOutcome::Failed
            });
            Ok(result)
        }
        Err(e) => {
            audit(AuditOutcome::Failed);
            Err(e)
        }
    }
}

/// The saved host's containers (Docker, else Podman), running or not.
#[tauri::command]
pub async fn server_containers(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    sudo: bool,
) -> Result<ContainerList, String> {
    let host = saved_host(&hosts, &host)?;
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &containers::list_command(sudo),
            containers::MAX_LIST_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    containers::parse_list(&out, sudo)
}

/// One container's status. Its environment and command line are never read.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_container_details(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    runtime: String,
    container: String,
    sudo: bool,
) -> Result<ContainerDetails, String> {
    let host = saved_host(&hosts, &host)?;
    let container = containers::check_container(&container)?;
    let command = containers::details_command(Runtime::parse(&runtime)?, container, sudo)?;
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            containers::MAX_DETAILS_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    containers::parse_details(container, &out)
}

/// CPU and memory of every running container, read once. Read-only.
#[tauri::command]
pub async fn server_container_stats(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    runtime: String,
    sudo: bool,
) -> Result<ContainerStats, String> {
    let host = saved_host(&hosts, &host)?;
    let command = containers::stats_command(Runtime::parse(&runtime)?, sudo);
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            containers::MAX_STATS_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    containers::parse_stats(&out, sudo)
}

/// A container's newest log lines; `lines` is clamped.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_container_logs(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    runtime: String,
    container: String,
    lines: u32,
    sudo: bool,
) -> Result<ServiceLogs, String> {
    let host = saved_host(&hosts, &host)?;
    let command = containers::logs_command(Runtime::parse(&runtime)?, &container, lines, sudo)?;
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            containers::MAX_LOG_OUTPUT * 2,
            READ_TIMEOUT,
        )
        .await?;
    Ok(containers::clean_logs(&out, &command))
}

/// The exact command a container change would run. Nothing is run.
#[tauri::command]
pub fn server_container_command(
    action: String,
    runtime: String,
    container: String,
    sudo: bool,
) -> Result<String, String> {
    containers::action_command(
        ContainerAction::parse(&action)?,
        Runtime::parse(&runtime)?,
        &container,
        sudo,
    )
}

/// Makes a container change the person agreed to, with the command built
/// again here exactly as `server_container_command` showed it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_container_action(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    action: String,
    runtime: String,
    container: String,
    sudo: bool,
) -> Result<ActionResult, String> {
    let host = saved_host(&hosts, &host)?;
    let command = containers::action_command(
        ContainerAction::parse(&action)?,
        Runtime::parse(&runtime)?,
        &container,
        sudo,
    )?;
    change(
        &sessions,
        &host,
        &vault,
        &extensions,
        command,
        "containers",
        sudo,
    )
    .await
}

/// The exact command a container shell would run; nothing runs.
#[tauri::command]
pub fn server_container_shell_command(
    runtime: String,
    container: String,
    shell: String,
    sudo: bool,
) -> Result<String, String> {
    containers::shell_command(Runtime::parse(&runtime)?, &container, &shell, sudo)
}

/// Opens a shell inside a running container in a new terminal tab: one
/// fixed command (`docker exec -it -- NAME sh`) in a PTY on a connection of
/// its own (kept server connections close when idle; a terminal must not).
/// Asks the access policy and the command policy first and records
/// `server.change` with the command, never what is typed or shown.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_container_shell(
    window: tauri::Window,
    terminals: State<'_, Terminals>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    runtime: String,
    container: String,
    shell: String,
    sudo: bool,
    cols: u16,
    rows: u16,
    on_output: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
    on_exit: tauri::ipc::Channel<u32>,
) -> Result<u32, String> {
    let host = saved_host(&hosts, &host)?;
    let command = containers::shell_command(Runtime::parse(&runtime)?, &container, &shell, sudo)?;
    let check = CommandCheck {
        host: &host.name,
        command: &command,
        origin: CommandOrigin::Server { tool: "containers" },
    };
    if let PolicyDecision::Deny { reason } = extensions.check_command(&check) {
        return Err(format!(
            "Your organization's policy does not allow this: {reason}"
        ));
    }
    let audit = |outcome: AuditOutcome| {
        extensions.audit(AuditEvent {
            action: AuditAction::ServerChange,
            outcome,
            target: target(&host),
            detail: command.clone(),
        });
    };
    let login = Login::for_host(&host);
    let opened = async {
        check_access(&extensions, login.clone())
            .await
            .map_err(|e| e.unattended_message())?;
        let (client, _) = connect_client(ConnectRequest::for_host(&host), &vault)
            .await
            .map_err(|e| e.unattended_message())?;
        open_terminal(
            &terminals,
            window.label(),
            Arc::new(client),
            &extensions,
            Arc::new(login),
            cols,
            rows,
            on_output,
            on_exit,
            Some(command.clone()),
        )
        .await
        .map_err(|e| match e {
            ShellError::Ssh(e) => e.to_string(),
            ShellError::State(message) => message,
        })
    }
    .await;
    audit(if opened.is_ok() {
        AuditOutcome::Succeeded
    } else {
        AuditOutcome::Failed
    });
    opened
}

/// The images on a saved host and which containers use each. Read-only.
#[tauri::command]
pub async fn server_images(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    runtime: String,
    sudo: bool,
) -> Result<ImageList, String> {
    let host = saved_host(&hosts, &host)?;
    let command = images::list_command(Runtime::parse(&runtime)?, sudo);
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            images::MAX_LIST_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    images::parse_list(&out, sudo)
}

/// The exact command an image clean-up would run; nothing runs.
#[tauri::command]
pub fn server_image_command(
    action: String,
    runtime: String,
    image: Option<String>,
    sudo: bool,
) -> Result<String, String> {
    images::action_command(
        ImageAction::parse(&action)?,
        Runtime::parse(&runtime)?,
        image.as_deref(),
        sudo,
    )
}

/// Runs an image clean-up the person agreed to, with the command built
/// again here exactly as `server_image_command` showed it. Never forced.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_image_action(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    action: String,
    runtime: String,
    image: Option<String>,
    sudo: bool,
) -> Result<ActionResult, String> {
    let host = saved_host(&hosts, &host)?;
    let command = images::action_command(
        ImageAction::parse(&action)?,
        Runtime::parse(&runtime)?,
        image.as_deref(),
        sudo,
    )?;
    change(
        &sessions,
        &host,
        &vault,
        &extensions,
        command,
        "images",
        sudo,
    )
    .await
}

/// The saved host's processes, busiest first (command names only).
#[tauri::command]
pub async fn server_processes(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
) -> Result<ProcessList, String> {
    let host = saved_host(&hosts, &host)?;
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            processes::LIST_COMMAND,
            processes::MAX_LIST_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    processes::parse_list(&out)
}

/// The exact command that would signal a process. Nothing is run.
#[tauri::command]
pub fn server_process_command(signal: String, pid: u32, sudo: bool) -> Result<String, String> {
    processes::signal_command(Signal::parse(&signal)?, pid, sudo)
}

/// Signals a process the person agreed to stop, with the command built
/// again here exactly as `server_process_command` showed it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_process_signal(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    signal: String,
    pid: u32,
    sudo: bool,
) -> Result<ActionResult, String> {
    let host = saved_host(&hosts, &host)?;
    let command = processes::signal_command(Signal::parse(&signal)?, pid, sudo)?;
    change(
        &sessions,
        &host,
        &vault,
        &extensions,
        command,
        "processes",
        sudo,
    )
    .await
}

/// The saved host's file systems and how full each is.
#[tauri::command]
pub async fn server_disks(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
) -> Result<Vec<Filesystem>, String> {
    let host = saved_host(&hosts, &host)?;
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            disk::DF_COMMAND,
            disk::MAX_DF_OUTPUT,
            READ_TIMEOUT,
        )
        .await?;
    let list = disk::parse_df(&out);
    if list.is_empty() {
        return Err(format!(
            "{} did not report any disks (needs a Linux or Unix server with df)",
            host.name
        ));
    }
    Ok(list)
}

/// The folders in `path` on the saved host, biggest first. Reads only.
#[tauri::command]
pub async fn server_folder_sizes(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    path: String,
    sudo: bool,
) -> Result<FolderSizes, String> {
    let host = saved_host(&hosts, &host)?;
    let path = disk::check_path(&path)?;
    let command = disk::du_command(&path, sudo)?;
    let timeout = Duration::from_secs(u64::from(disk::DU_SECONDS) + 15);
    let (out, _) = sessions
        .run(
            &host,
            &vault,
            &extensions,
            &command,
            disk::MAX_DU_OUTPUT,
            timeout,
        )
        .await?;
    let shown = command
        .split_once("; ")
        .map_or(command.as_str(), |(_, c)| c)
        .to_string();
    Ok(disk::parse_du(&path, &out, shown))
}

/// The login user's `~/.ssh/authorized_keys` on the saved host.
#[tauri::command]
pub async fn server_keys(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
) -> Result<KeyList, String> {
    let host = saved_host(&hosts, &host)?;
    let sftp = sessions.sftp(&host, &vault, &extensions).await?;
    let file = KeysFile::read(&sftp).await?;
    Ok(file.list())
}

/// Checks a public key the person pasted, for the confirmation.
#[tauri::command]
pub fn server_key_check(key: String) -> Result<NewKey, String> {
    keys::check_new_key(&key)
}

/// Adds a public key to `authorized_keys`. The key is checked again here.
#[tauri::command]
pub async fn server_key_add(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    key: String,
) -> Result<KeyList, String> {
    let host = saved_host(&hosts, &host)?;
    let new = keys::check_new_key(&key)?;
    let sftp = sessions.sftp(&host, &vault, &extensions).await?;
    let file = KeysFile::read(&sftp).await?;
    let text = keys::with_key(file.text(), &new)?;
    let what = keys::describe(true, &file.path, &new.kind, &new.fingerprint, &new.comment);
    file.save(&sftp, &host, &extensions, what, text).await
}

/// Removes the key on `line` of `authorized_keys`, if that line still holds
/// `key` (the base64 blob as listed).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn server_key_remove(
    sessions: State<'_, ServerSessions>,
    hosts: State<'_, Hosts>,
    vault: State<'_, VaultState>,
    extensions: State<'_, Extensions>,
    host: String,
    line: usize,
    key: String,
) -> Result<KeyList, String> {
    let host = saved_host(&hosts, &host)?;
    let sftp = sessions.sftp(&host, &vault, &extensions).await?;
    let file = KeysFile::read(&sftp).await?;
    let listed = file.list();
    let Some(old) = listed.keys.iter().find(|k| k.line == line && k.key == key) else {
        return Err(
            "authorized_keys changed since it was read. Read it again and try once more.".into(),
        );
    };
    let what = keys::describe(false, &file.path, &old.kind, &old.fingerprint, &old.comment);
    let text = keys::without_key(file.text(), line, &key)?;
    file.save(&sftp, &host, &extensions, what, text).await
}

/// `authorized_keys` as read: where it is, what it holds, its mode.
struct KeysFile {
    dir: String,
    path: String,
    text: Option<String>,
    mode: Option<u32>,
}

/// The SFTP error for a path that does not exist.
fn is_missing(e: &SshError) -> bool {
    matches!(e, SshError::Files { reason, .. } if reason.starts_with("No such file"))
}

impl KeysFile {
    async fn read(sftp: &Sftp) -> Result<Self, String> {
        let home = sftp.home().await.map_err(|e| e.to_string())?;
        let home = disk::check_path(&home)
            .map_err(|_| "the server gave an unusable home folder".to_string())?;
        let dir = if home == "/" {
            "/.ssh".to_string()
        } else {
            format!("{home}/.ssh")
        };
        let path = format!("{dir}/authorized_keys");
        let stat = match sftp.stat(&path).await {
            Ok(stat) => stat,
            Err(e) if is_missing(&e) => {
                return Ok(Self {
                    dir,
                    path,
                    text: None,
                    mode: None,
                })
            }
            Err(e) => return Err(e.to_string()),
        };
        if stat.kind != EntryKind::File {
            return Err(format!(
                "{path} is not a plain file (it is a link or a folder), so Setu leaves it alone"
            ));
        }
        let bytes = sftp
            .read_file(&path, keys::MAX_FILE)
            .await
            .map_err(|e| e.to_string())?;
        let text = String::from_utf8(bytes)
            .map_err(|_| format!("{path} is not text, so Setu leaves it alone"))?;
        Ok(Self {
            dir,
            path,
            text: Some(text),
            mode: stat.permissions,
        })
    }

    fn text(&self) -> &str {
        self.text.as_deref().unwrap_or_default()
    }

    fn list(&self) -> KeyList {
        let mut list = keys::parse(&self.path, self.text());
        list.missing = self.text.is_none();
        list
    }

    /// Asks the policy, writes `text` safely and records the change. The
    /// new file is written beside the old one and read back before it takes
    /// its place, so a dropped connection never leaves a half-written file.
    async fn save(
        self,
        sftp: &Sftp,
        host: &Host,
        extensions: &Extensions,
        what: String,
        text: String,
    ) -> Result<KeyList, String> {
        if text.len() as u64 > keys::MAX_FILE {
            return Err("authorized_keys would grow too big for Setu to manage".into());
        }
        let check = CommandCheck {
            host: &host.name,
            command: &what,
            origin: CommandOrigin::Server { tool: "keys" },
        };
        if let PolicyDecision::Deny { reason } = extensions.check_command(&check) {
            return Err(format!(
                "Your organization's policy does not allow this: {reason}"
            ));
        }
        let outcome = self.write(sftp, &text).await;
        extensions.audit(AuditEvent {
            action: AuditAction::ServerChange,
            outcome: if outcome.is_ok() {
                AuditOutcome::Succeeded
            } else {
                AuditOutcome::Failed
            },
            target: target(host),
            detail: what,
        });
        outcome?;
        Ok(Self {
            text: Some(text),
            ..self
        }
        .list())
    }

    async fn write(&self, sftp: &Sftp, text: &str) -> Result<(), String> {
        let err = |e: SshError| e.to_string();
        let new = format!("{}.setu-new", self.path);
        let old = format!("{}.setu-old", self.path);
        if self.text.is_none() {
            match sftp.stat(&old).await {
                Ok(_) => {
                    return Err(format!(
                        "{old} is left from an earlier change and may be the only copy of your keys. Look at it on the server first."
                    ))
                }
                Err(e) if is_missing(&e) => {}
                Err(e) => return Err(err(e)),
            }
            match sftp.stat(&self.dir).await {
                Ok(s) if s.kind == EntryKind::Dir => {}
                Ok(_) => return Err(format!("{} is not a folder", self.dir)),
                Err(e) if is_missing(&e) => {
                    sftp.mkdir(&self.dir).await.map_err(err)?;
                    sftp.set_attributes(&self.dir, mode(0o700), false)
                        .await
                        .map_err(err)?;
                }
                Err(e) => return Err(err(e)),
            }
        }
        for stray in [&new, &old] {
            remove_file_if_there(sftp, stray).await?;
        }
        sftp.write_file(&new, text.as_bytes()).await.map_err(err)?;
        let written = async {
            sftp.set_attributes(&new, mode(keys::keep_mode(self.mode)), false)
                .await
                .map_err(err)?;
            let back = sftp.read_file(&new, keys::MAX_FILE).await.map_err(err)?;
            if back != text.as_bytes() {
                return Err(
                    "the new authorized_keys did not read back the same, so it was not used"
                        .to_string(),
                );
            }
            Ok(())
        }
        .await;
        if let Err(e) = written {
            let _ = sftp.remove(&new).await;
            return Err(e);
        }
        if self.text.is_none() {
            return sftp.rename(&new, &self.path).await.map_err(err);
        }
        sftp.rename(&self.path, &old).await.map_err(err)?;
        if let Err(e) = sftp.rename(&new, &self.path).await {
            // Put the old file back; it was never changed.
            let back = sftp.rename(&old, &self.path).await;
            let _ = sftp.remove(&new).await;
            return Err(match back {
                Ok(()) => err(e),
                Err(_) => format!(
                    "{}. Your old keys are kept at {old}: rename it back to authorized_keys on the server.",
                    err(e)
                ),
            });
        }
        let _ = sftp.remove(&old).await;
        Ok(())
    }
}

fn mode(m: u32) -> Change {
    Change {
        mode: Some(m),
        ..Change::default()
    }
}

/// Removes a leftover temporary file, only if it is a plain file.
async fn remove_file_if_there(sftp: &Sftp, path: &str) -> Result<(), String> {
    match sftp.stat(path).await {
        Ok(s) if s.kind == EntryKind::File => sftp.remove(path).await.map_err(|e| e.to_string()),
        Ok(_) => Err(format!("{path} is in the way and is not a file")),
        Err(e) if is_missing(&e) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Closes the kept connection to `host`, if any (the view moved on).
#[tauri::command]
pub async fn server_disconnect(
    sessions: State<'_, ServerSessions>,
    host: String,
) -> Result<(), String> {
    if let Some((client, _)) = sessions.kept.lock().await.remove(&host) {
        let _ = client.disconnect().await;
    }
    Ok(())
}

/// `user@host:port`, as the other audit records write it.
pub(crate) fn target(host: &Host) -> String {
    format!(
        "{}@{}:{}",
        user_or_local(host.user.as_deref().unwrap_or_default()),
        host.host.trim(),
        host.port
    )
}
