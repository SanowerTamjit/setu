//! `kubectl port-forward` on a saved host, for a Kubernetes tunnel.
//!
//! It runs in a PTY so that the host hangs it up when the SSH channel
//! closes: without one kubectl stays behind with its port open. Whoever
//! owns a [`KubeForward`] must stop using its port as soon as
//! [`KubeForward::ended`] resolves, because any program on the host can
//! take the port then.

use crate::server::READ_TIMEOUT;
use setu_server::kubernetes::{forward_problem, forwarded_port, ForwardProblem};
use setu_ssh::{ShellSize, SshClient, SshError, SshShell};
use std::sync::{Arc, Mutex};
use tokio::sync::watch;

/// Output kept, newest last: enough for the last error.
const MAX_OUTPUT: usize = 8 * 1024;
/// Wide enough that nothing is cut; kubectl does not wrap.
const SIZE: ShellSize = ShellSize {
    cols: 500,
    rows: 50,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Starting,
    /// Listening on this port of the host's loopback.
    Listening(u16),
    Ended,
}

/// A running `kubectl port-forward`. Dropping it closes its channel, which
/// ends kubectl.
pub(crate) struct KubeForward {
    shell: SshShell,
    output: Arc<Mutex<String>>,
    stage: watch::Receiver<Stage>,
    /// The port of the host's loopback it listens on.
    pub(crate) port: u16,
    pod_port: u16,
    sudo: bool,
}

/// Stands where output was cut, so that the rest of that line is not taken
/// for a whole one.
const CUT: char = '…';

/// Adds what arrived, keeping the newest `MAX_OUTPUT` bytes.
fn keep(output: &mut String, bytes: &[u8]) {
    output.push_str(&String::from_utf8_lossy(bytes));
    if output.len() > MAX_OUTPUT {
        let mut cut = output.len() - MAX_OUTPUT + CUT.len_utf8();
        while !output.is_char_boundary(cut) {
            cut += 1;
        }
        output.drain(..cut);
        output.insert(0, CUT);
    }
}

impl KubeForward {
    /// Starts `command` and waits until it listens.
    pub(crate) async fn open(
        client: &SshClient,
        command: &str,
        pod_port: u16,
        sudo: bool,
    ) -> Result<Self, ForwardProblem> {
        let output = Arc::new(Mutex::new(String::new()));
        let (tell, mut stage) = watch::channel(Stage::Starting);
        let tell = Arc::new(tell);
        let (kept, heard) = (Arc::clone(&output), Arc::clone(&tell));
        let shell = client
            .open_exec_pty(
                command,
                SIZE,
                move |bytes| {
                    let Ok(mut kept) = kept.lock() else { return };
                    keep(&mut kept, bytes);
                    if *heard.borrow() == Stage::Starting {
                        if let Some(port) = forwarded_port(&kept, pod_port) {
                            heard.send_replace(Stage::Listening(port));
                        }
                    }
                },
                move |_| {
                    tell.send_replace(Stage::Ended);
                },
            )
            .await
            .map_err(|e| match e {
                SshError::NoTerminal => ForwardProblem {
                    message: "This server does not allow a terminal for this login (PermitTTY or no-pty), and without one kubectl would keep running after the tunnel stops.".into(),
                    lasting: true,
                },
                e => ForwardProblem {
                    message: e.to_string(),
                    lasting: false,
                },
            })?;
        let answered = tokio::time::timeout(READ_TIMEOUT, async {
            stage
                .wait_for(|s| *s != Stage::Starting)
                .await
                .map_or(Stage::Ended, |s| *s)
        })
        .await;
        let now = match answered {
            Ok(stage) => stage,
            Err(_) => {
                shell.close();
                return Err(ForwardProblem {
                    message: format!(
                        "The cluster did not answer kubectl within {} seconds.",
                        READ_TIMEOUT.as_secs()
                    ),
                    lasting: false,
                });
            }
        };
        let mut forward = KubeForward {
            shell,
            output,
            stage,
            port: 0,
            pod_port,
            sudo,
        };
        match now {
            Stage::Listening(port) => {
                forward.port = port;
                Ok(forward)
            }
            _ => Err(forward.why()),
        }
    }

    /// Resolves once kubectl is gone.
    pub(crate) async fn ended(&mut self) {
        // An error means the channel's task is gone, and kubectl with it.
        let _ = self.stage.wait_for(|s| *s == Stage::Ended).await;
    }

    /// Why it ended, from the last it said.
    pub(crate) fn why(&self) -> ForwardProblem {
        let said = self.output.lock().map(|o| o.clone()).unwrap_or_default();
        forward_problem(&said, self.pod_port, self.sudo)
    }

    /// Hangs kubectl up.
    pub(crate) fn close(&self) {
        self.shell.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_newest_output_is_kept() {
        let mut out = String::new();
        keep(&mut out, "é".repeat(MAX_OUTPUT).as_bytes());
        assert!(out.len() <= MAX_OUTPUT);
        keep(&mut out, b"error: lost connection to pod\r\n");
        assert!(out.len() <= MAX_OUTPUT);
        assert!(out.ends_with("lost connection to pod\r\n"));
    }

    #[test]
    fn a_line_cut_in_the_middle_is_not_read_as_a_whole_one() {
        let forged = "Forwarding from 127.0.0.1:22 -> 80\r\n";
        // Padding of every length around the limit, so that the cut falls on
        // the first letter of the forged line in one of them.
        for extra in 0..forged.len() + 8 {
            let mut out = String::new();
            keep(&mut out, format!("Warning: {forged}").as_bytes());
            let rest = MAX_OUTPUT - forged.len() - 4 + extra;
            keep(&mut out, "x".repeat(rest).as_bytes());
            assert_eq!(forwarded_port(&out, 80), None, "{extra}");
        }
    }
}
