//! SSH port-forwarding helpers.

use std::net::SocketAddr;
use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::{JoinHandle, JoinSet};
use tracing::{debug, info, warn};

use crate::error::{ProtocolError, ProtocolResult};
use crate::ssh::config::{TunnelingKind, TunnelingRule};
use crate::ssh::session::ClientHandler;

type Handle = Arc<russh::client::Handle<ClientHandler>>;

/// Start a port-forwarding rule on the given session.
///
/// Returns the locally-bound address string (local/dynamic) or
/// `"<remote>:<port>"` (remote forwarding).
pub async fn start_forwarding(
    handle: Handle,
    rule: &TunnelingRule,
) -> ProtocolResult<String> {
    let mut forwarding = start_scoped_forwarding(handle, rule).await?;
    // Existing callers manage the forward independently of the terminal.
    drop(forwarding.task.take());
    Ok(forwarding.address.clone())
}

/// A forward owned by an interactive terminal. Dropping it stops its local listener.
pub struct Forwarding {
    address: String,
    task: Option<JoinHandle<()>>,
}

impl Forwarding {
    pub fn address(&self) -> &str {
        &self.address
    }

    fn abort(&self) {
        if let Some(task) = &self.task {
            task.abort();
        }
    }

    /// Wait for cancellation to finish so the next session can bind the port.
    pub async fn stop(mut self) {
        self.abort();
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

impl Drop for Forwarding {
    fn drop(&mut self) {
        self.abort();
    }
}

pub(crate) async fn start_scoped_forwarding(
    handle: Handle,
    rule: &TunnelingRule,
) -> ProtocolResult<Forwarding> {
    match rule.kind {
        TunnelingKind::Local => start_local(handle, rule).await,
        TunnelingKind::Remote => Ok(Forwarding {
            address: start_remote(handle, rule).await?,
            task: None,
        }),
        TunnelingKind::Dynamic => start_dynamic(handle, rule).await,
    }
}

// ---------------------------------------------------------------------------
// Local forwarding
// ---------------------------------------------------------------------------

async fn start_local(handle: Handle, rule: &TunnelingRule) -> ProtocolResult<Forwarding> {
    let bind_addr = format!(
        "{}:{}",
        if rule.src_host.is_empty() { "127.0.0.1" } else { &rule.src_host },
        rule.src_port
    );
    let listener = TcpListener::bind(&bind_addr)
        .await
        .map_err(ProtocolError::Io)?;
    let bound = listener.local_addr().map_err(ProtocolError::Io)?;

    info!("ssh: local forwarding {} → {}:{} started", bound, rule.dst_host, rule.dst_port);

    let dst_host = rule.dst_host.clone();
    let dst_port = rule.dst_port;
    let rule_name = rule.name.clone();

    let task = tokio::spawn(async move {
        let mut connections = JoinSet::new();
        loop {
            tokio::select! {
                _ = connections.join_next(), if !connections.is_empty() => {}
                accepted = listener.accept() => match accepted {
                    Ok((tcp, peer)) => {
                        debug!("ssh[{rule_name}]: accepted local fwd connection from {peer}");
                        connections.spawn(handle_local(
                            Arc::clone(&handle), tcp, peer, dst_host.clone(), dst_port,
                        ));
                    }
                    Err(e) => {
                        warn!("ssh: local fwd listener error: {e}");
                        break;
                    }
                }
            }
        }
    });

    Ok(Forwarding { address: bound.to_string(), task: Some(task) })
}

async fn handle_local(
    handle: Handle,
    mut tcp: tokio::net::TcpStream,
    peer: SocketAddr,
    host: String,
    port: u16,
) {
    let src_ip = peer.ip().to_string();
    let ch = match tokio::time::timeout(
        std::time::Duration::from_secs(30),
        handle.channel_open_direct_tcpip(&host, port as u32, &src_ip, peer.port() as u32),
    )
    .await
    {
        Ok(Ok(channel)) => channel,
        Ok(Err(e)) => {
            warn!("ssh: failed to open direct-tcpip channel to {host}:{port}: {e}");
            return;
        }
        Err(_) => {
            warn!("ssh: timeout opening direct-tcpip channel to {host}:{port}");
            return;
        }
    };
    let mut channel = ch.into_stream();
    let _ = tokio::io::copy_bidirectional(&mut tcp, &mut channel).await;
}

// ---------------------------------------------------------------------------
// Remote forwarding
// ---------------------------------------------------------------------------

async fn start_remote(handle: Handle, rule: &TunnelingRule) -> ProtocolResult<String> {
    handle
        .tcpip_forward(&rule.src_host, rule.src_port as u32)
        .await
        .map_err(ProtocolError::Ssh)?;

    let addr = format!("{}:{}", rule.src_host, rule.src_port);
    info!("ssh: remote forwarding {addr} → {}:{}", rule.dst_host, rule.dst_port);
    Ok(addr)
}

// ---------------------------------------------------------------------------
// Dynamic forwarding (SOCKS5 proxy on local port)
// ---------------------------------------------------------------------------

async fn start_dynamic(handle: Handle, rule: &TunnelingRule) -> ProtocolResult<Forwarding> {
    let bind_addr = format!(
        "{}:{}",
        if rule.src_host.is_empty() { "127.0.0.1" } else { &rule.src_host },
        rule.src_port
    );
    let listener = TcpListener::bind(&bind_addr)
        .await
        .map_err(ProtocolError::Io)?;
    let bound = listener.local_addr().map_err(ProtocolError::Io)?;

    info!("ssh: dynamic (SOCKS5) forwarding on {bound}");

    let rule_name = rule.name.clone();

    let task = tokio::spawn(async move {
        let mut connections = JoinSet::new();
        loop {
            tokio::select! {
                _ = connections.join_next(), if !connections.is_empty() => {}
                accepted = listener.accept() => match accepted {
                    Ok((stream, peer)) => {
                        debug!("ssh[{rule_name}]: dynamic fwd connection from {peer}");
                        connections.spawn(handle_socks5(Arc::clone(&handle), stream, peer));
                    }
                    Err(e) => {
                        warn!("ssh: dynamic fwd listener error: {e}");
                        break;
                    }
                }
            }
        }
    });

    Ok(Forwarding { address: bound.to_string(), task: Some(task) })
}

async fn handle_socks5(handle: Handle, mut stream: tokio::net::TcpStream, _peer: SocketAddr) {
    // SOCKS5 greeting
    let mut buf = [0u8; 2];
    if stream.read_exact(&mut buf).await.is_err() { return; }
    let n_methods = buf[1] as usize;
    let mut methods = vec![0u8; n_methods];
    if stream.read_exact(&mut methods).await.is_err() { return; }
    let _ = stream.write_all(&[0x05, 0x00]).await;

    // SOCKS5 request
    let mut req = [0u8; 4];
    if stream.read_exact(&mut req).await.is_err() { return; }
    if req[0] != 0x05 || req[1] != 0x01 { return; }

    let (host, port) = match req[3] {
        0x01 => {
            let mut addr = [0u8; 4];
            if stream.read_exact(&mut addr).await.is_err() { return; }
            let mut p = [0u8; 2];
            if stream.read_exact(&mut p).await.is_err() { return; }
            (std::net::Ipv4Addr::from(addr).to_string(), u16::from_be_bytes(p))
        }
        0x03 => {
            let mut len = [0u8; 1];
            if stream.read_exact(&mut len).await.is_err() { return; }
            let mut domain = vec![0u8; len[0] as usize];
            if stream.read_exact(&mut domain).await.is_err() { return; }
            let mut p = [0u8; 2];
            if stream.read_exact(&mut p).await.is_err() { return; }
            (String::from_utf8_lossy(&domain).to_string(), u16::from_be_bytes(p))
        }
        _ => return,
    };

    let ch = match handle
        .channel_open_direct_tcpip(&host, port as u32, "127.0.0.1", 0)
        .await
    {
        Ok(c) => c,
        Err(_) => {
            let _ = stream.write_all(&[0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]).await;
            return;
        }
    };

    let _ = stream.write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]).await;

    let mut ch_stream = ch.into_stream();
    let _ = tokio::io::copy_bidirectional(&mut stream, &mut ch_stream).await;
}
