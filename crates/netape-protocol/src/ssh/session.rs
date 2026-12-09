//! SSH session: russh Handler + connect/authenticate logic.
//!
//! The public entry is [`connect`], which returns a ready-to-use [`SshSession`].

#[cfg(test)]
mod tests;

use std::sync::Arc;

use russh::client::{self, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{PrivateKeyWithHashAlg, PublicKey, decode_secret_key};
use russh::Disconnect;
use tracing::{debug, info, warn};

use crate::error::{ProtocolError, ProtocolResult};
use crate::ssh::channel::{exec, ExecResult, PtyChannel, PtySize};
use crate::ssh::config::{
    AuthMethod, KbiPrompt, KbiResponder, SshConfig, TunnelingRule,
};
use crate::ssh::known_hosts::{HostKeyResponder, KnownHostsVerifier};
use crate::ssh::proxy::tcp_connect;
use crate::ssh::tunneling::{start_forwarding, start_scoped_forwarding, Forwarding};

// ---------------------------------------------------------------------------
// ClientHandler — russh event handler
// ---------------------------------------------------------------------------

pub struct ClientHandler {
    pub(crate) known_hosts: Arc<KnownHostsVerifier>,
    pub(crate) server_host: String,
    pub(crate) server_port: u16,
    pub(crate) host_key_responder: Option<HostKeyResponder>,
}

impl client::Handler for ClientHandler {
    type Error = ProtocolError;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        self.known_hosts.verify(
            &self.server_host, self.server_port, server_public_key, self.host_key_responder.as_ref(),
        ).await?;
        Ok(true)
    }
}

// ---------------------------------------------------------------------------
// SshSession — public API
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct SshSession {
    /// Shared handle — all channel methods take `&self`, so Arc is appropriate.
    pub(crate) handle: Arc<Handle<ClientHandler>>,
    config: SshConfig,
    jump_sessions: Vec<SshSession>,
}

impl SshSession {
    /// True only after the SSH transport has closed (keepalive detects stale peers).
    pub fn is_closed(&self) -> bool {
        self.handle.is_closed()
    }

    pub async fn open_shell(&self, size: PtySize) -> ProtocolResult<PtyChannel> {
        PtyChannel::open(&self.handle, size, &self.config.term, &self.config.env).await
    }

    pub async fn open_sftp(&self) -> ProtocolResult<super::sftp::SftpChannel> {
        super::sftp::open(&self.handle).await
    }

    pub async fn exec_cmd(&self, command: &str) -> ProtocolResult<ExecResult> {
        exec(&self.handle, command).await
    }

    pub async fn exec_monitored(&self, command: &str, timeout_secs: u64, cancel: tokio::sync::watch::Receiver<bool>, on_output: impl Fn(&str)) -> ProtocolResult<super::channel::MonitoredExecResult> {
        super::channel::exec_monitored(&self.handle, command, timeout_secs, cancel, on_output).await
    }

    pub async fn start_forwarding(&self, rule: &TunnelingRule) -> ProtocolResult<String> {
        start_forwarding(Arc::clone(&self.handle), rule).await
    }

    pub async fn start_scoped_forwarding(&self, rule: &TunnelingRule) -> ProtocolResult<Forwarding> {
        start_scoped_forwarding(Arc::clone(&self.handle), rule).await
    }

    /// Open a raw direct-tcpip SSH channel to `host:port`.
    /// The returned stream implements `AsyncRead + AsyncWrite` and can be
    /// split with `tokio::io::split` for concurrent reading and writing.
    pub async fn open_direct_tcpip(
        &self,
        host: &str,
        port: u16,
    ) -> ProtocolResult<impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + 'static> {
        let ch = self.handle
            .channel_open_direct_tcpip(host, port as u32, "127.0.0.1", 0)
            .await
            .map_err(ProtocolError::Ssh)?;
        Ok(ch.into_stream())
    }

    pub async fn disconnect(self) -> ProtocolResult<()> {
        self.handle
            .disconnect(Disconnect::ByApplication, "bye", "en")
            .await
            .map_err(ProtocolError::Ssh)
    }
}

// ---------------------------------------------------------------------------
// connect() — top-level entry point
// ---------------------------------------------------------------------------

pub async fn connect(config: &SshConfig) -> ProtocolResult<SshSession> {
    connect_with(config, None, None).await
}

pub async fn connect_with(
    config: &SshConfig,
    kbi: Option<KbiResponder>,
    host_key_responder: Option<HostKeyResponder>,
) -> ProtocolResult<SshSession> {
    let mut chain = config.jump_host_configs.iter().map(Box::as_ref).chain(std::iter::once(config));
    let first = chain.next().expect("SSH connection has a destination");
    let tcp = tcp_connect(&first.host, first.port, &first.proxy).await?;
    let mut session = connect_stream(first, tcp, kbi.clone(), host_key_responder.clone()).await?;
    for hop in chain {
        let stream = session.open_direct_tcpip(&hop.host, hop.port).await?;
        let mut next = connect_stream(hop, stream, kbi.clone(), host_key_responder.clone()).await?;
        next.jump_sessions.push(session);
        session = next;
    }
    Ok(session)
}

async fn connect_stream(
    config: &SshConfig,
    stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    kbi: Option<KbiResponder>,
    host_key_responder: Option<HostKeyResponder>,
) -> ProtocolResult<SshSession> {
    let handler = ClientHandler {
        known_hosts: Arc::new(KnownHostsVerifier::new(KnownHostsVerifier::default_path())),
        server_host: config.host.clone(),
        server_port: config.port,
        host_key_responder,
    };
    info!("ssh: connecting to {}:{}", config.host, config.port);
    let handle = client::connect_stream(Arc::new(build_russh_config(config)), stream, handler).await?;
    authenticate(handle, config, kbi).await
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

async fn authenticate(
    mut handle: Handle<ClientHandler>,
    config: &SshConfig,
    kbi: Option<KbiResponder>,
) -> ProtocolResult<SshSession> {
    match &config.auth {
        AuthMethod::Password(pw) => {
            debug!("ssh: authenticating with password");
            let res = handle
                .authenticate_password(&config.username, pw.clone())
                .await
                .map_err(ProtocolError::Ssh)?;
            if !res.success() {
                return Err(ProtocolError::AuthFailed);
            }
        }

        AuthMethod::PublicKey { keys } => {
            if keys.is_empty() {
                warn!("ssh: public-key auth requested but no keys available");
                return Err(ProtocolError::AuthFailed);
            }
            let hash_alg = handle
                .best_supported_rsa_hash()
                .await
                .map_err(ProtocolError::Ssh)?
                .flatten();

            // Try each candidate key in order until one authenticates.
            let mut authenticated = false;
            for (i, entry) in keys.iter().enumerate() {
                let key = match load_private_key(&entry.private_key_pem, entry.passphrase.as_deref()) {
                    Ok(k) => k,
                    Err(e) => {
                        warn!("ssh: skipping unusable key #{i}: {e}");
                        continue;
                    }
                };
                let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg.clone());
                let res = handle
                    .authenticate_publickey(&config.username, key_with_alg)
                    .await
                    .map_err(ProtocolError::Ssh)?;
                if res.success() {
                    debug!("ssh: public-key auth succeeded with key #{i}");
                    authenticated = true;
                    break;
                }
                debug!("ssh: public-key #{i} rejected, trying next");
            }
            if !authenticated {
                return Err(ProtocolError::AuthFailed);
            }
        }

        AuthMethod::KeyboardInteractive => {
            debug!("ssh: authenticating with keyboard-interactive");
            authenticate_keyboard_interactive(&mut handle, config, kbi).await?;
        }

        AuthMethod::SshAgent { socket_path } => {
            tokio::time::timeout(
                std::time::Duration::from_secs(30),
                authenticate_agent(&mut handle, &config.username, socket_path.as_deref()),
            ).await.map_err(|_| ProtocolError::Other("SSH agent authentication timed out".into()))??;
        }

        AuthMethod::None => {
            let res = handle
                .authenticate_none(&config.username)
                .await
                .map_err(ProtocolError::Ssh)?;
            if !res.success() {
                return Err(ProtocolError::AuthFailed);
            }
        }
    }

    info!("ssh: authenticated as {}", config.username);
    Ok(SshSession {
        handle: Arc::new(handle),
        config: config.clone(),
        jump_sessions: Vec::new(),
    })
}

async fn authenticate_agent(handle: &mut Handle<ClientHandler>, username: &str, socket_path: Option<&str>) -> ProtocolResult<()> {
    use russh::keys::agent::{AgentIdentity, client::AgentClient};
    #[cfg(unix)]
    let agent = match socket_path {
        Some(path) => AgentClient::connect_uds(path).await,
        None => AgentClient::connect_env().await,
    };
    #[cfg(windows)]
    let agent = {
        let configured = std::env::var("SSH_AUTH_SOCK").ok().filter(|value| !value.is_empty());
        AgentClient::connect_named_pipe(socket_path.or(configured.as_deref()).unwrap_or(r"\\.\pipe\openssh-ssh-agent")).await
    };
    let mut agent = agent.map_err(|error| ProtocolError::Other(format!("Cannot connect to SSH agent: {error}")))?;
    let identities = agent.request_identities().await?;
    if identities.is_empty() {
        return Err(ProtocolError::Other("SSH agent has no loaded keys".into()));
    }
    let hash = handle.best_supported_rsa_hash().await?.flatten();
    for identity in identities {
        let result = match identity {
            AgentIdentity::PublicKey { key, .. } => handle.authenticate_publickey_with(username, key, hash, &mut agent).await,
            AgentIdentity::Certificate { certificate, .. } => handle.authenticate_certificate_with(username, certificate, hash, &mut agent).await,
        };
        match result {
            Ok(result) if result.success() => return Ok(()),
            Ok(_) => {}
            Err(error) => return Err(ProtocolError::Other(format!("SSH agent could not sign: {error}"))),
        }
    }
    Err(ProtocolError::AuthFailed)
}

/// Drive the keyboard-interactive challenge–response loop.
///
/// The server may send any number of `InfoRequest`s (each with zero or more
/// prompts). Answers are gathered through the [`KbiResponder`] callback. If no
/// responder is supplied, empty answers are sent (which still works for servers
/// that send a zero-prompt request).
async fn authenticate_keyboard_interactive(
    handle: &mut Handle<ClientHandler>,
    config: &SshConfig,
    kbi: Option<KbiResponder>,
) -> ProtocolResult<()> {
    let mut response = handle
        .authenticate_keyboard_interactive_start(config.username.clone(), None)
        .await
        .map_err(ProtocolError::Ssh)?;

    loop {
        match response {
            KeyboardInteractiveAuthResponse::Success => return Ok(()),
            KeyboardInteractiveAuthResponse::Failure { .. } => {
                return Err(ProtocolError::AuthFailed);
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                let answers = if prompts.is_empty() {
                    Vec::new()
                } else if let Some(responder) = &kbi {
                    let mapped: Vec<KbiPrompt> = prompts
                        .iter()
                        .map(|p| KbiPrompt { prompt: p.prompt.clone(), echo: p.echo })
                        .collect();
                    let count = mapped.len();
                    let mut a = responder(name, instructions, mapped).await;
                    // Guard against a responder returning the wrong count.
                    a.resize(count, String::new());
                    a
                } else {
                    vec![String::new(); prompts.len()]
                };

                response = handle
                    .authenticate_keyboard_interactive_respond(answers)
                    .await
                    .map_err(ProtocolError::Ssh)?;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn build_russh_config(config: &SshConfig) -> client::Config {
    client::Config {
        // Send SSH keepalive packets at the configured interval so the server
        // doesn't close idle connections. inactivity_timeout is intentionally
        // left at its default (None) — we never want the CLIENT to self-disconnect.
        keepalive_interval: Some(config.heartbeat),
        keepalive_max: 3,
        inactivity_timeout: None,
        ..<client::Config as Default>::default()
    }
}

fn load_private_key(
    pem: &str,
    passphrase: Option<&str>,
) -> ProtocolResult<russh::keys::PrivateKey> {
    decode_secret_key(pem, passphrase).map_err(ProtocolError::SshKey)
}
