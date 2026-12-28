//! Connecting and authenticating.

use crate::known_hosts::{self, HostKeyInfo, Verdict};
use crate::shell::{ShellSize, SshShell};
use crate::tunnel::{self, RemoteForwards, RemoteTarget};
use crate::SshError;
use russh::client::{self, ChannelOpenHandle, Handle, Msg};
use russh::keys::{Algorithm, EcdsaCurve, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{kex, Preferred};
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use zeroize::Zeroizing;

/// One way to prove who you are to the server.
// `Certificate { key, cert }` is specified with the certificate by value, as
// other crates build it. Only a few `Auth` values exist at a time, so the size
// difference costs nothing worth a `Box`.
#[allow(clippy::large_enum_variant)]
#[derive(Clone)]
pub enum Auth {
    /// Keys held by the running ssh-agent (`SSH_AUTH_SOCK` on Unix, the
    /// OpenSSH agent pipe or Pageant on Windows).
    Agent,
    /// A private key file, with its passphrase if it is encrypted.
    KeyFile {
        path: PathBuf,
        passphrase: Option<Zeroizing<String>>,
    },
    Password(Zeroizing<String>),
    /// An OpenSSH user certificate and its private key, both held in memory
    /// (never read from or written to disk). The server must trust the CA
    /// that signed the certificate, and the certificate must name the login
    /// user as a principal. The `PrivateKey` is not wrapped in `Zeroizing`
    /// because ssh-key's `PrivateKey` already zeroizes its secret on drop.
    Certificate {
        key: Arc<russh::keys::PrivateKey>,
        cert: russh::keys::Certificate,
    },
}

impl std::fmt::Debug for Auth {
    // Never print secrets.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Auth::Agent => write!(f, "Agent"),
            Auth::KeyFile { path, passphrase } => f
                .debug_struct("KeyFile")
                .field("path", path)
                .field("passphrase", &passphrase.as_ref().map(|_| "<redacted>"))
                .finish(),
            Auth::Password(_) => write!(f, "Password(<redacted>)"),
            // The private key is never printed; the certificate is public.
            Auth::Certificate { cert, .. } => f
                .debug_struct("Certificate")
                .field("key_id", &cert.key_id())
                .field("principals", &cert.valid_principals())
                .field("valid_before", &cert.valid_before())
                .finish(),
        }
    }
}

impl Auth {
    fn label(&self) -> String {
        match self {
            Auth::Agent => "ssh-agent".into(),
            Auth::KeyFile { path, .. } => format!("key {}", path.display()),
            Auth::Password(_) => "password".into(),
            Auth::Certificate { .. } => "certificate".into(),
        }
    }

    /// What OpenSSH tries when nothing is configured: the agent, then the
    /// default key files that exist in `ssh_dir`.
    pub fn defaults(ssh_dir: &Path) -> Vec<Auth> {
        let mut out = vec![Auth::Agent];
        for name in [
            "id_ed25519",
            "id_ecdsa",
            "id_ed25519_sk",
            "id_ecdsa_sk",
            "id_rsa",
        ] {
            let path = ssh_dir.join(name);
            if path.is_file() {
                out.push(Auth::KeyFile {
                    path,
                    passphrase: None,
                });
            }
        }
        out
    }
}

/// Where and how to connect.
#[derive(Debug, Clone)]
pub struct ConnectOptions {
    pub host: String,
    pub port: u16,
    pub user: String,
    /// Tried in order until one succeeds. Empty means [`Auth::defaults`].
    pub auth: Vec<Auth>,
    /// Hosts to hop through first (ProxyJump), outermost first.
    pub jump: Vec<ConnectOptions>,
    /// The `known_hosts` file to verify against.
    pub known_hosts: PathBuf,
    pub timeout: Duration,
}

impl ConnectOptions {
    /// Options with defaults: port 22, default auth, `~/.ssh/known_hosts`.
    pub fn new(host: impl Into<String>, user: impl Into<String>) -> Self {
        ConnectOptions {
            host: host.into(),
            port: 22,
            user: user.into(),
            auth: Vec::new(),
            jump: Vec::new(),
            known_hosts: known_hosts::default_path().unwrap_or_else(|| "known_hosts".into()),
            timeout: Duration::from_secs(15),
        }
    }

    pub fn port(mut self, port: u16) -> Self {
        self.port = port;
        self
    }

    pub fn auth(mut self, auth: Auth) -> Self {
        self.auth.push(auth);
        self
    }

    pub fn known_hosts(mut self, path: impl Into<PathBuf>) -> Self {
        self.known_hosts = path.into();
        self
    }

    pub fn jump(mut self, via: ConnectOptions) -> Self {
        self.jump.push(via);
        self
    }
}

/// The russh handler: verifies the server key and remembers why it refused one.
pub(crate) struct Verifier {
    host: String,
    port: u16,
    known_hosts: PathBuf,
    refusal: Arc<Mutex<Option<SshError>>>,
    /// Remote forwards this connection asked for; others are refused.
    forwards: RemoteForwards,
}

impl client::Handler for Verifier {
    type Error = russh::Error;

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<Msg>,
        _connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        tunnel::accept_forwarded(&self.forwards, channel, connected_port, reply).await;
        Ok(())
    }

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let (info, verdict) = match key {
            PublicKeyOrCertificate::PublicKey { key, .. } => (
                HostKeyInfo::new(&self.host, self.port, key),
                known_hosts::check(&self.known_hosts, &self.host, self.port, key),
            ),
            PublicKeyOrCertificate::Certificate(cert) => {
                let plain = russh::keys::PublicKey::from(cert.public_key().clone());
                let verdict = known_hosts::check_certificate(
                    &self.known_hosts,
                    &self.host,
                    self.port,
                    cert,
                    std::time::SystemTime::now(),
                );
                // No @cert-authority line vouches for it: the certificate's
                // own key may still be a host the user trusted by hand (as
                // OpenSSH does); otherwise it is an unknown key, to be shown
                // to the user, never accepted.
                // The same goes for a certificate a listed CA signed but that
                // is invalid here (expired, other host names): a key the user
                // pinned still works, as in OpenSSH. A pinned key never
                // overrides a revocation (Revoked), and with no pinned key the
                // original refusal stands; it is never turned into Unknown.
                let verdict = match verdict {
                    Ok(Verdict::Unknown) => {
                        known_hosts::check(&self.known_hosts, &self.host, self.port, &plain)
                    }
                    Err(e) => {
                        match known_hosts::check(&self.known_hosts, &self.host, self.port, &plain) {
                            Ok(Verdict::Trusted) => Ok(Verdict::Trusted),
                            Ok(v @ (Verdict::Changed { .. } | Verdict::Revoked { .. })) => Ok(v),
                            _ => Err(e),
                        }
                    }
                    other => other,
                };
                (HostKeyInfo::new(&self.host, self.port, &plain), verdict)
            }
        };
        match verdict {
            Ok(Verdict::Trusted) => Ok(true),
            Ok(Verdict::Unknown) => {
                self.refuse(SshError::UnknownHostKey {
                    key: Box::new(info),
                });
                Ok(false)
            }
            Ok(Verdict::Revoked { line }) => {
                self.refuse(SshError::HostKeyRevoked {
                    key: Box::new(info),
                    known_hosts: self.known_hosts.clone(),
                    line,
                });
                Ok(false)
            }
            Ok(Verdict::Changed { line }) => {
                self.refuse(SshError::HostKeyChanged {
                    key: Box::new(info),
                    known_hosts: self.known_hosts.clone(),
                    line,
                });
                Ok(false)
            }
            Err(e) => {
                self.refuse(e);
                Ok(false)
            }
        }
    }
}

impl Verifier {
    fn refuse(&self, err: SshError) {
        if let Ok(mut slot) = self.refusal.lock() {
            *slot = Some(err);
        }
    }
}

/// An authenticated SSH connection.
pub struct SshClient {
    handle: Handle<Verifier>,
    /// Jump connections must stay open while this one uses them.
    _via: Vec<SshClient>,
    host: String,
    forwards: RemoteForwards,
}

impl std::fmt::Debug for SshClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshClient")
            .field("host", &self.host)
            .finish_non_exhaustive()
    }
}

impl SshClient {
    /// The host this connection logged in to (the last hop, not a jump host).
    pub fn host(&self) -> &str {
        &self.host
    }

    /// Whether the connection has closed (the server went away, the network
    /// dropped, or [`SshClient::disconnect`] was called).
    pub fn is_closed(&self) -> bool {
        self.handle.is_closed()
    }

    pub(crate) fn handle(&self) -> &Handle<Verifier> {
        &self.handle
    }

    pub(crate) fn remember_remote(&self, port: u32, target: RemoteTarget) {
        if let Ok(mut forwards) = self.forwards.lock() {
            forwards.insert(port, target);
        }
    }

    pub(crate) fn forget_remote(&self, port: u32) {
        if let Ok(mut forwards) = self.forwards.lock() {
            forwards.remove(&port);
        }
    }
}

/// Strong key exchanges that russh stopped offering by default in 0.67 because
/// they are slow, in the order it used to offer them.
const LARGE_DH_GROUPS: &[kex::Name] = &[
    kex::DH_G18_SHA512,
    kex::DH_G17_SHA512,
    kex::DH_G16_SHA512,
    kex::DH_G15_SHA512,
];

/// russh's own list, with [`LARGE_DH_GROUPS`] back ahead of group 14, so a
/// server that allows nothing else can still be reached.
fn key_exchanges() -> Vec<kex::Name> {
    let mut names = Preferred::DEFAULT.kex.to_vec();
    names.retain(|name| !LARGE_DH_GROUPS.contains(name));
    let at = names
        .iter()
        .position(|name| *name == kex::DH_G14_SHA256)
        .unwrap_or(names.len());
    names.splice(at..at, LARGE_DH_GROUPS.iter().copied());
    names
}

fn config() -> Arc<client::Config> {
    let mut config = client::Config::default();
    // Keep idle sessions alive through NAT and firewalls.
    config.keepalive_interval = Some(Duration::from_secs(30));
    config.keepalive_max = 3;
    config.preferred = Preferred {
        // Let servers that hold a host certificate present it;
        // `check_server_key` then needs a matching `@cert-authority` line
        // (or the certificate's own key in known_hosts) to accept it.
        host_key_certificates: Cow::Borrowed(&[
            Algorithm::Ed25519,
            Algorithm::Ecdsa {
                curve: EcdsaCurve::NistP256,
            },
            Algorithm::Ecdsa {
                curve: EcdsaCurve::NistP384,
            },
            Algorithm::Ecdsa {
                curve: EcdsaCurve::NistP521,
            },
            Algorithm::Rsa {
                hash: Some(HashAlg::Sha512),
            },
            Algorithm::Rsa {
                hash: Some(HashAlg::Sha256),
            },
        ]),
        kex: Cow::Owned(key_exchanges()),
        ..Preferred::DEFAULT
    };
    Arc::new(config)
}

/// Connects (through any jump hosts), verifies the host key and authenticates.
pub async fn connect(opts: &ConnectOptions) -> Result<SshClient, SshError> {
    let timeout = opts.timeout;
    let fut = connect_inner(opts);
    match tokio::time::timeout(timeout * (opts.jump.len() as u32 + 1), fut).await {
        Ok(res) => res,
        Err(_) => Err(SshError::Timeout {
            host: opts.host.clone(),
            port: opts.port,
        }),
    }
}

async fn connect_inner(opts: &ConnectOptions) -> Result<SshClient, SshError> {
    for o in opts.jump.iter().chain(std::iter::once(opts)) {
        known_hosts::check_host(&o.host).map_err(|_| SshError::Connect {
            host: o.host.clone(),
            port: o.port,
            reason: "that is not a valid host name or address".into(),
        })?;
    }
    // Connect through the jump chain: each hop opens a direct-tcpip channel
    // to the next host, and the SSH session runs inside that channel.
    let mut via: Vec<SshClient> = Vec::new();
    for hop in &opts.jump {
        let next = match via.last() {
            None => connect_tcp(hop).await?,
            Some(prev) => connect_through(prev, hop).await?,
        };
        via.push(next);
    }
    let mut client = match via.last() {
        None => connect_tcp(opts).await?,
        Some(prev) => connect_through(prev, opts).await?,
    };
    client._via = via;
    Ok(client)
}

fn verifier(opts: &ConnectOptions) -> (Verifier, Arc<Mutex<Option<SshError>>>) {
    let refusal = Arc::new(Mutex::new(None));
    (
        Verifier {
            host: opts.host.clone(),
            port: opts.port,
            known_hosts: opts.known_hosts.clone(),
            refusal: Arc::clone(&refusal),
            forwards: RemoteForwards::default(),
        },
        refusal,
    )
}

/// Prefers the verifier's reason (unknown or changed host key) over russh's generic error.
fn handshake_error(
    opts: &ConnectOptions,
    refusal: &Mutex<Option<SshError>>,
    err: russh::Error,
) -> SshError {
    if let Some(reason) = refusal.lock().ok().and_then(|mut r| r.take()) {
        return reason;
    }
    match err {
        russh::Error::IO(e) => SshError::Connect {
            host: opts.host.clone(),
            port: opts.port,
            reason: e.to_string(),
        },
        other => SshError::Protocol(other.to_string()),
    }
}

async fn connect_tcp(opts: &ConnectOptions) -> Result<SshClient, SshError> {
    let (handler, refusal) = verifier(opts);
    let forwards = Arc::clone(&handler.forwards);
    let handle = client::connect(config(), (opts.host.as_str(), opts.port), handler)
        .await
        .map_err(|e| handshake_error(opts, &refusal, e))?;
    finish(handle, opts, forwards).await
}

async fn connect_through(prev: &SshClient, opts: &ConnectOptions) -> Result<SshClient, SshError> {
    let channel = prev
        .handle
        .channel_open_direct_tcpip(opts.host.clone(), opts.port.into(), "127.0.0.1", 0)
        .await
        .map_err(|e| SshError::Connect {
            host: opts.host.clone(),
            port: opts.port,
            reason: format!("jump host {} could not open a tunnel: {e}", prev.host),
        })?;
    let (handler, refusal) = verifier(opts);
    let forwards = Arc::clone(&handler.forwards);
    let handle = client::connect_stream(config(), channel.into_stream(), handler)
        .await
        .map_err(|e| handshake_error(opts, &refusal, e))?;
    finish(handle, opts, forwards).await
}

async fn finish(
    mut handle: Handle<Verifier>,
    opts: &ConnectOptions,
    forwards: RemoteForwards,
) -> Result<SshClient, SshError> {
    authenticate(&mut handle, opts).await?;
    Ok(SshClient {
        handle,
        _via: Vec::new(),
        host: opts.host.clone(),
        forwards,
    })
}

async fn authenticate(
    handle: &mut Handle<Verifier>,
    opts: &ConnectOptions,
) -> Result<(), SshError> {
    let methods = if opts.auth.is_empty() {
        let ssh_dir = opts
            .known_hosts
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        Auth::defaults(&ssh_dir)
    } else {
        opts.auth.clone()
    };

    let mut tried = Vec::new();
    for method in &methods {
        tried.push(method.label());
        let ok = match method {
            Auth::Agent => try_agent(handle, &opts.user).await?,
            Auth::KeyFile { path, passphrase } => {
                let key = match russh::keys::load_secret_key(
                    path,
                    passphrase.as_deref().map(|p| p.as_str()),
                ) {
                    Ok(key) => key,
                    Err(russh::keys::Error::KeyIsEncrypted) => {
                        // With default keys, skip an encrypted one; when the user named it, ask.
                        if opts.auth.is_empty() {
                            continue;
                        }
                        return Err(SshError::KeyNeedsPassphrase { path: path.clone() });
                    }
                    Err(e) => {
                        return Err(SshError::Key {
                            path: path.clone(),
                            reason: e.to_string(),
                        })
                    }
                };
                if crate::keys::is_security_key(key.algorithm()) {
                    try_security_key(handle, &opts.user, path, &key).await?
                } else {
                    let hash = handle.best_supported_rsa_hash().await?.flatten();
                    handle
                        .authenticate_publickey(
                            &opts.user,
                            PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                        )
                        .await?
                        .success()
                }
            }
            Auth::Password(pw) => handle
                .authenticate_password(&opts.user, pw.as_str())
                .await?
                .success(),
            Auth::Certificate { key, cert } => {
                // russh 0.66 signs with the hash it is given; for RSA ask the
                // server for the best of SHA-512/256 (never SHA-1), as for
                // plain public keys. Other key types ignore it.
                let hash = handle.best_supported_rsa_hash().await?.flatten();
                handle
                    .authenticate_openssh_cert(
                        &opts.user,
                        PrivateKeyWithHashAlg::new(key.clone(), hash),
                        cert.clone(),
                    )
                    .await?
                    .success()
            }
        };
        if ok {
            return Ok(());
        }
    }
    Err(SshError::AuthFailed {
        user: opts.user.clone(),
        host: opts.host.clone(),
        tried,
    })
}

type Agent = russh::keys::agent::client::AgentClient<
    Box<dyn russh::keys::agent::client::AgentStream + Send + Unpin>,
>;

/// The running ssh-agent: `SSH_AUTH_SOCK` on Unix, the OpenSSH agent pipe
/// or Pageant on Windows. `None` when there is none.
async fn connect_agent() -> Option<Agent> {
    use russh::keys::agent::client::AgentClient;
    #[cfg(unix)]
    {
        AgentClient::connect_env().await.ok().map(|a| a.dynamic())
    }
    #[cfg(windows)]
    {
        match AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
            Ok(a) => Some(a.dynamic()),
            Err(_) => AgentClient::connect_pageant()
                .await
                .ok()
                .map(|a| a.dynamic()),
        }
    }
}

/// Tries every key the agent holds. No agent running is not an error. A
/// security key that cannot sign (unplugged, or not touched in time) is
/// skipped so the agent's other keys still get their turn.
async fn try_agent(handle: &mut Handle<Verifier>, user: &str) -> Result<bool, SshError> {
    let Some(mut agent) = connect_agent().await else {
        return Ok(false);
    };
    let Ok(identities) = agent.request_identities().await else {
        return Ok(false);
    };
    let hash = handle.best_supported_rsa_hash().await?.flatten();
    for identity in identities {
        let russh::keys::agent::AgentIdentity::PublicKey { key, .. } = identity else {
            continue;
        };
        let security_key = crate::keys::is_security_key(key.algorithm());
        match handle
            .authenticate_publickey_with(user, key, hash, &mut agent)
            .await
        {
            Ok(result) if result.success() => return Ok(true),
            Ok(_) => continue,
            Err(_) if security_key => continue,
            Err(e) => return Err(SshError::Protocol(format!("ssh-agent: {e}"))),
        }
    }
    Ok(false)
}

/// Signs in with a FIDO2/U2F key file (`id_ed25519_sk` and the like). The
/// file holds only a handle; the signature comes from the device, which
/// OpenSSH's agent talks to. So the key is handed to the agent if it does
/// not hold it yet, and the agent asks the device to sign.
async fn try_security_key(
    handle: &mut Handle<Verifier>,
    user: &str,
    path: &Path,
    key: &russh::keys::PrivateKey,
) -> Result<bool, SshError> {
    let fail = |reason: String| SshError::SecurityKey {
        path: path.to_path_buf(),
        reason,
    };
    let mut agent = connect_agent().await.ok_or_else(|| {
        fail("security keys sign through ssh-agent, and none is running. Start ssh-agent (on Windows, the OpenSSH Authentication Agent service) and try again".into())
    })?;
    let public = key.public_key().clone();
    let held = agent
        .request_identities()
        .await
        .map_err(|e| fail(format!("ssh-agent did not answer: {e}")))?
        .into_iter()
        .any(|id| matches!(id, russh::keys::agent::AgentIdentity::PublicKey { key, .. } if key.key_data() == public.key_data()));
    if !held {
        agent.add_identity(key, &[]).await.map_err(|e| {
            fail(format!(
                "ssh-agent would not take the key ({e}). Its OpenSSH may be older than 8.2, which added security keys"
            ))
        })?;
    }
    match handle
        .authenticate_publickey_with(user, public, None, &mut agent)
        .await
    {
        Ok(result) => Ok(result.success()),
        Err(_) => Err(fail(
            "the key did not sign. Check that it is plugged in, touch it when it blinks, and enter its PIN if asked".into(),
        )),
    }
}

impl SshClient {
    /// Opens an interactive login shell with a PTY of the given size.
    /// Output is streamed to `on_output`; `on_exit` gets the exit code once.
    pub async fn open_shell<O, E>(
        &self,
        size: ShellSize,
        on_output: O,
        on_exit: E,
    ) -> Result<SshShell, SshError>
    where
        O: FnMut(&[u8]) + Send + 'static,
        E: FnOnce(Option<u32>) + Send + 'static,
    {
        let channel = self.handle.channel_open_session().await?;
        // Prompt themes (Starship, Oh My Posh, Powerlevel10k) look for
        // COLORTERM to use 24-bit colour. Most servers only accept LANG and
        // LC_* (AcceptEnv), so don't wait for an answer and don't fail.
        let _ = channel.set_env(false, "COLORTERM", "truecolor").await;
        channel
            .request_pty(
                true,
                "xterm-256color",
                size.cols.into(),
                size.rows.into(),
                0,
                0,
                &[],
            )
            .await?;
        channel.request_shell(true).await?;
        Ok(SshShell::start(channel, on_output, on_exit))
    }

    /// Runs one command in a PTY of the given size instead of a login shell
    /// (for example `docker exec -it web sh`). The session ends when the
    /// command does. The caller builds `command` from checked inputs: it is
    /// passed to the server's shell as is.
    pub async fn open_exec_pty<O, E>(
        &self,
        command: &str,
        size: ShellSize,
        on_output: O,
        on_exit: E,
    ) -> Result<SshShell, SshError>
    where
        O: FnMut(&[u8]) + Send + 'static,
        E: FnOnce(Option<u32>) + Send + 'static,
    {
        let mut channel = self.handle.channel_open_session().await?;
        let _ = channel.set_env(false, "COLORTERM", "truecolor").await;
        channel
            .request_pty(
                true,
                "xterm-256color",
                size.cols.into(),
                size.rows.into(),
                0,
                0,
                &[],
            )
            .await?;
        // OpenSSH runs the command even when it refused the terminal, and one
        // without a terminal is not hung up when the channel closes. So wait
        // for the answer.
        loop {
            match channel.wait().await {
                Some(russh::ChannelMsg::Success) => break,
                Some(russh::ChannelMsg::Failure) => {
                    let _ = channel.close().await;
                    return Err(SshError::NoTerminal);
                }
                Some(russh::ChannelMsg::Close) | None => return Err(SshError::Closed),
                Some(_) => {}
            }
        }
        channel.exec(true, command).await?;
        Ok(SshShell::start(channel, on_output, on_exit))
    }

    /// Runs one command without a PTY and returns its stdout and exit code.
    /// Opens a channel running a subsystem (such as `sftp`) as a byte stream.
    pub(crate) async fn subsystem(
        &self,
        name: &str,
    ) -> Result<russh::ChannelStream<client::Msg>, SshError> {
        let channel = self.handle.channel_open_session().await?;
        channel.request_subsystem(true, name).await?;
        Ok(channel.into_stream())
    }

    pub async fn exec(&self, command: &str) -> Result<(Vec<u8>, Option<u32>), SshError> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, command).await?;
        let mut out = Vec::new();
        let mut code = None;
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::Data { data } => out.extend_from_slice(&data),
                russh::ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                _ => {}
            }
        }
        Ok((out, code))
    }

    /// Runs one command without a PTY, collecting stdout and stderr together
    /// as they arrive. Only the last `max_bytes` are kept, so a chatty
    /// command cannot use up memory. Returns the output and the exit code.
    pub async fn run_command(
        &self,
        command: &str,
        max_bytes: usize,
    ) -> Result<(Vec<u8>, Option<u32>), SshError> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, command).await?;
        let mut out: Vec<u8> = Vec::new();
        let mut code = None;
        let keep = |data: &[u8], out: &mut Vec<u8>| {
            out.extend_from_slice(data);
            if out.len() > max_bytes {
                let cut = out.len() - max_bytes;
                out.drain(..cut);
            }
        };
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::Data { data } => keep(&data, &mut out),
                russh::ChannelMsg::ExtendedData { data, .. } => keep(&data, &mut out),
                russh::ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                _ => {}
            }
        }
        Ok((out, code))
    }

    /// Whether the server can open a TCP connection to `host:port`, and
    /// how long the round trip took: opens a forwarding channel and closes it
    /// at once, sending nothing. `host` must be a host name or address.
    pub async fn check_port(
        &self,
        host: &str,
        port: u16,
        timeout: Duration,
    ) -> Result<Duration, SshError> {
        crate::known_hosts::check_host(host).map_err(|_| {
            SshError::Tunnel(format!("{host:?} is not a valid host name or address"))
        })?;
        let start = std::time::Instant::now();
        let open = self
            .handle
            .channel_open_direct_tcpip(host, u32::from(port), "127.0.0.1", 0);
        match tokio::time::timeout(timeout, open).await {
            Ok(Ok(channel)) => {
                let took = start.elapsed();
                let _ = channel.close().await;
                Ok(took)
            }
            Ok(Err(e)) => Err(open_failure(e, host, port)),
            Err(_) => Err(SshError::Tunnel(format!(
                "no answer from {host}:{port} in time"
            ))),
        }
    }

    /// A TCP connection made by the server to `host:port`, as a byte
    /// stream (a `direct-tcpip` channel, like one tunnel connection). Used to
    /// look at a TLS certificate as the server sees it. `host` must be a host
    /// name or address.
    pub async fn open_tcp(
        &self,
        host: &str,
        port: u16,
        timeout: Duration,
    ) -> Result<russh::ChannelStream<client::Msg>, SshError> {
        crate::known_hosts::check_host(host).map_err(|_| {
            SshError::Tunnel(format!("{host:?} is not a valid host name or address"))
        })?;
        let open = self
            .handle
            .channel_open_direct_tcpip(host, u32::from(port), "127.0.0.1", 0);
        match tokio::time::timeout(timeout, open).await {
            Ok(Ok(channel)) => Ok(channel.into_stream()),
            Ok(Err(e)) => Err(open_failure(e, host, port)),
            Err(_) => Err(SshError::Tunnel(format!(
                "no answer from {host}:{port} in time"
            ))),
        }
    }

    /// Closes the connection.
    pub async fn disconnect(&self) -> Result<(), SshError> {
        self.handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await?;
        Ok(())
    }
}

/// Why the server could not open a forwarding channel, in words. The
/// server does not say why; ConnectFailed covers refused, no route and its
/// own timeout.
fn open_failure(e: russh::Error, host: &str, port: u16) -> SshError {
    SshError::Tunnel(match e {
        russh::Error::ChannelOpenFailure(russh::ChannelOpenFailure::ConnectFailed) => format!(
            "the server could not connect to {host}:{port} (nothing is listening, or a firewall refused it)"
        ),
        russh::Error::ChannelOpenFailure(russh::ChannelOpenFailure::AdministrativelyProhibited) => {
            "the server does not allow forwarding (AllowTcpForwarding in its sshd_config)".into()
        }
        e => format!("the server could not connect to {host}:{port} ({e})"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::ssh_key::{certificate, Algorithm, LineEnding};
    use russh::keys::PrivateKey;

    /// Standard base64 with padding (the test needs no more than this).
    fn base64(bytes: &[u8]) -> String {
        const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let n =
                chunk.iter().fold(0u32, |n, b| (n << 8) | u32::from(*b)) << (8 * (3 - chunk.len()));
            for i in 0..4 {
                if i <= chunk.len() {
                    out.push(char::from(T[((n >> (18 - 6 * i)) & 63) as usize]));
                } else {
                    out.push('=');
                }
            }
        }
        out
    }

    /// Hardened servers may allow nothing but these.
    #[test]
    fn large_dh_groups_are_offered_after_the_elliptic_curves() {
        let offered = config().preferred.kex.to_vec();
        let at = |name| offered.iter().position(|n| *n == name);
        let curve = at(kex::CURVE25519).expect("curve25519 is offered");
        for group in LARGE_DH_GROUPS {
            assert!(at(*group).expect("group is offered") > curve, "{group:?}");
        }
        for name in Preferred::DEFAULT.kex.iter() {
            assert!(offered.contains(name), "{name:?} is still offered");
        }
        for weak in [kex::DH_G1_SHA1, kex::DH_G14_SHA1, kex::NONE] {
            assert!(!offered.contains(&weak), "{weak:?} is not offered");
        }
    }

    #[test]
    fn certificate_debug_redacts_key() {
        let mut rng = rand::rng();
        let ca = PrivateKey::random(&mut rng, Algorithm::Ed25519).expect("ca");
        let key = PrivateKey::random(&mut rng, Algorithm::Ed25519).expect("key");
        let mut builder =
            certificate::Builder::new_with_random_nonce(&mut rng, key.public_key(), 0, 1_000_000)
                .expect("builder");
        builder.key_id("setu-test-cert").expect("key id");
        builder.valid_principal("ops").expect("principal");
        let cert = builder.sign(&ca).expect("sign");

        let shown = format!(
            "{:?}",
            Auth::Certificate {
                key: Arc::new(key.clone()),
                cert,
            }
        );
        assert!(shown.contains("key_id"), "{shown}");
        assert!(
            shown.contains("setu-test-cert") && shown.contains("ops"),
            "{shown}"
        );
        assert!(!shown.contains("PRIVATE"), "{shown}");

        // None of the private key's bytes, in hex or base64.
        let seed = key
            .key_data()
            .ed25519()
            .expect("ed25519")
            .private
            .to_bytes();
        let hex: String = seed.iter().map(|b| format!("{b:02x}")).collect();
        assert!(!shown.to_lowercase().contains(&hex), "{shown}");
        let pem = key.to_openssh(LineEnding::LF).expect("encode");
        let body: String = pem.lines().filter(|l| !l.starts_with("-----")).collect();
        assert!(!shown.contains(&body[..40]), "{shown}");
        let b64 = base64(&seed);
        assert!(!shown.contains(&b64), "{shown}");
    }
}
