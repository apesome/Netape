use std::collections::BTreeMap;
use std::future::Future;
use std::io::{self, Write};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use russh::keys::{ssh_key::HashAlg, PublicKey};
use serde::Serialize;

use crate::error::{ProtocolError, ProtocolResult};

static STORE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyPrompt {
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    pub previous_fingerprint: Option<String>,
}

pub type HostKeyResponder =
    Arc<dyn Fn(HostKeyPrompt) -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

pub struct KnownHostsVerifier {
    path: PathBuf,
}

impl KnownHostsVerifier {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn default_path() -> PathBuf {
        dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Netape")
            .join("known_hosts")
    }

    pub async fn verify(
        &self,
        host: &str,
        port: u16,
        key: &PublicKey,
        responder: Option<&HostKeyResponder>,
    ) -> ProtocolResult<()> {
        if host.is_empty() || host.chars().any(|character| character.is_whitespace() || character.is_control()) {
            return Err(ProtocolError::Other("Invalid SSH host name".into()));
        }
        let address = if port == 22 { host.to_string() } else { format!("[{host}]:{port}") };
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let previous = {
            let _guard = STORE_LOCK.lock().unwrap();
            self.read()?.remove(&address)
        };
        if previous.as_deref() == Some(&fingerprint) {
            return Ok(());
        }
        let approved = match responder {
            Some(respond) => respond(HostKeyPrompt {
                host: host.to_string(),
                port,
                fingerprint: fingerprint.clone(),
                previous_fingerprint: previous.clone(),
            }).await,
            None => false,
        };
        if !approved {
            return Err(ProtocolError::Other(format!(
                "SSH host key not trusted for {address} ({fingerprint})"
            )));
        }

        let _guard = STORE_LOCK.lock().unwrap();
        let mut current = self.read()?;
        if current.get(&address) == Some(&fingerprint) {
            return Ok(());
        }
        if current.get(&address) != previous.as_ref() {
            return Err(ProtocolError::Other(format!(
                "The saved SSH host key for {address} changed during confirmation. Reconnect to review it."
            )));
        }
        current.insert(address, fingerprint);
        let directory = self.path.parent().unwrap_or_else(|| std::path::Path::new("."));
        std::fs::create_dir_all(directory)?;
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        for (host, fingerprint) in current {
            writeln!(file, "{host} {fingerprint}")?;
        }
        file.as_file().sync_all()?;
        file.persist(&self.path).map_err(|error| error.error)?;
        Ok(())
    }

    fn read(&self) -> io::Result<BTreeMap<String, String>> {
        match std::fs::read_to_string(&self.path) {
            Ok(content) => Ok(content.lines().filter_map(|line| {
                let (host, fingerprint) = line.split_once(' ')?;
                Some((host.to_string(), fingerprint.to_string()))
            }).collect()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(error) => Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::{ssh_key::Algorithm, PrivateKey};

    #[tokio::test]
    async fn new_and_replaced_keys_require_approval_and_are_remembered() {
        let directory = tempfile::tempdir().unwrap();
        let store = KnownHostsVerifier::new(directory.path().join("known_hosts"));
        let original = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let replacement = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let initial_approval: HostKeyResponder = Arc::new(|prompt| Box::pin(async move {
            assert_eq!(prompt.host, "bastion.example");
            assert_eq!(prompt.port, 2222);
            assert!(prompt.previous_fingerprint.is_none());
            true
        }));
        let rotation_approval: HostKeyResponder = Arc::new(|prompt| Box::pin(async move {
            assert!(prompt.previous_fingerprint.is_some());
            true
        }));
        assert!(store.verify("bastion.example", 2222, original.public_key(), None).await.is_err());
        store.verify("bastion.example", 2222, original.public_key(), Some(&initial_approval)).await.unwrap();
        assert!(store.verify("bastion.example", 2222, replacement.public_key(), None).await.is_err());
        store.verify("bastion.example", 2222, original.public_key(), None).await.unwrap();
        store.verify("bastion.example", 2222, replacement.public_key(), Some(&rotation_approval)).await.unwrap();
        assert!(store.verify("bastion.example", 2222, original.public_key(), None).await.is_err());
        store.verify("bastion.example", 2222, replacement.public_key(), None).await.unwrap();
    }
}
