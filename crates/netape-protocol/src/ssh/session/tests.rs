use super::*;
use crate::ssh::config::TunnelingKind;
use russh::{keys::ssh_key::Algorithm, keys::PrivateKey, server, Channel};
use std::time::Duration;
use tokio::{
    io::{self, AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::oneshot,
    time::timeout,
};
use tokio_socks::tcp::Socks5Stream;

struct EchoServer;

impl server::Handler for EchoServer {
    type Error = russh::Error;

    async fn auth_password(&mut self, _: &str, _: &str) -> Result<server::Auth, Self::Error> {
        Ok(server::Auth::Accept)
    }

    async fn channel_open_session(
        &mut self,
        _: Channel<server::Msg>,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<server::Msg>,
        _: &str,
        _: u32,
        _: &str,
        _: u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        tokio::spawn(async move {
            let (mut reader, mut writer) = io::split(channel.into_stream());
            let _ = io::copy(&mut reader, &mut writer).await;
        });
        Ok(true)
    }
}

async fn connect_test_server(
    server_config: Arc<server::Config>,
) -> (SshSession, server::Handle) {
    let (client_io, server_io) = io::duplex(64 * 1024);
    let server_task = tokio::spawn(async move {
        server::run_stream(server_config, server_io, EchoServer).await.unwrap()
    });
    let config = SshConfig::test("test", 22, "test", "test");
    let directory = tempfile::tempdir().unwrap();
    let handler = ClientHandler {
        known_hosts: Arc::new(KnownHostsVerifier::new(directory.path().join("known_hosts"))),
        host_key_responder: Some(Arc::new(|_| Box::pin(async { true }))),
        server_host: "test".into(),
        server_port: 22,
    };
    let client = client::connect_stream(Arc::new(build_russh_config(&config)), client_io, handler)
        .await
        .unwrap();
    let server = server_task.await.unwrap();
    let server_handle = server.handle();
    tokio::spawn(server);
    (authenticate(client, &config, None).await.unwrap(), server_handle)
}

async fn open_proxy(address: &str) -> Socks5Stream<TcpStream> {
    let mut proxy = Socks5Stream::connect(address, ("127.0.0.1", 80))
        .await
        .unwrap();
    proxy.write_all(b"through the proxy").await.unwrap();
    let mut reply = [0; 17];
    proxy.read_exact(&mut reply).await.unwrap();
    assert_eq!(&reply, b"through the proxy");
    proxy
}

#[tokio::test]
async fn socks_port_can_be_reused_after_ssh_disconnect() {
    timeout(Duration::from_secs(10), async {
        let config = Arc::new(server::Config {
            keys: vec![PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()],
            ..server::Config::default()
        });
        let (old_session, old_server) = connect_test_server(config.clone()).await;
        let mut rule = TunnelingRule {
            name: "test proxy".into(),
            kind: TunnelingKind::Dynamic,
            src_host: "127.0.0.1".into(),
            src_port: 0,
            dst_host: String::new(),
            dst_port: 0,
        };
        let forward = old_session.start_scoped_forwarding(&rule).await.unwrap();
        let address: std::net::SocketAddr = forward.address().parse().unwrap();
        rule.src_port = address.port();
        let (exit_tx, exit_rx) = oneshot::channel();
        let pty = old_session.open_shell(PtySize { rows: 24, cols: 80 }).await.unwrap();
        let _pty = pty.spawn(
            |_| {},
            |_| async move {
                forward.stop().await;
                let _ = exit_tx.send(());
            },
        );
        let mut old_proxy = open_proxy(&address.to_string()).await;

        old_server.disconnect(Disconnect::ByApplication, "test disconnect".into(), "en".into())
            .await
            .unwrap();
        exit_rx.await.unwrap();
        assert!(TcpStream::connect(address).await.is_err());
        assert!(matches!(old_proxy.read(&mut [0]).await, Ok(0) | Err(_)));

        let (new_session, _) = connect_test_server(config).await;
        let new_forward = new_session.start_scoped_forwarding(&rule).await.unwrap();
        assert_eq!(new_forward.address(), address.to_string());
        drop(open_proxy(new_forward.address()).await);
        new_forward.stop().await;
    })
    .await
    .expect("SSH forwarding and reconnect should complete");
}


#[tokio::test]
async fn connection_status_tracks_transport_closure() {
    timeout(Duration::from_secs(10), async {
        let config = Arc::new(server::Config {
            keys: vec![PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()],
            ..server::Config::default()
        });
        let (session, server) = connect_test_server(config).await;
        assert!(!session.is_closed());
        // Finishing an individual channel must not mark the connection offline.
        let channel = session.handle.channel_open_session().await.unwrap();
        channel.close().await.unwrap();
        assert!(!session.is_closed());
        server.disconnect(russh::Disconnect::ByApplication, "closed".into(), "en".into()).await.unwrap();
        while !session.is_closed() {
            tokio::task::yield_now().await;
        }
    }).await.unwrap();
}
