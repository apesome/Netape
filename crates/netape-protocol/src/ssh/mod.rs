//! SSH protocol implementation.
//!
//! # Public API
//!
//! ```text
//! ssh::connect(&config)      →  SshSession
//! session.open_shell(size)   →  PtyChannel
//! session.exec(cmd)          →  (exit_code, stdout)
//! session.start_local_fwd()  →  bound local port
//! ```

pub mod channel;
pub mod config;
pub mod known_hosts;
pub mod proxy;
pub mod session;
pub mod sftp;
pub mod tunneling;

pub use channel::{PtyChannel, PtyHandle, PtySize};
pub use config::{KbiPrompt, KbiResponder, PrivateKeyEntry, SshConfig};
pub use known_hosts::{HostKeyPrompt, HostKeyResponder};
pub use session::SshSession;
pub use sftp::SftpChannel;

use crate::error::ProtocolResult;

/// Top-level entry point: build a config from a [`netape_domain::host::Host`]
/// and open an authenticated SSH session.
pub async fn connect(config: &SshConfig) -> ProtocolResult<SshSession> {
    session::connect(config).await
}

/// Connect with optional responders for authentication and host trust prompts.
pub async fn connect_with(
    config: &SshConfig,
    kbi: Option<KbiResponder>,
    host_key: Option<HostKeyResponder>,
) -> ProtocolResult<SshSession> {
    session::connect_with(config, kbi, host_key).await
}
