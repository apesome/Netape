use super::{notify_progress, s, write_json, Out};
use serde_json::{json, Value};
use smb2::{ClientConfig, DirectoryEntry, ErrorKind, SmbClient, Tree};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Default)]
pub(super) struct SmbSession {
    runtime: Option<tokio::runtime::Runtime>,
    connection: Option<Share>,
}

struct Share {
    client: SmbClient,
    tree: Tree,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_share_escape_paths() {
        assert_eq!(remote_path("/目录/file.txt").unwrap(), "目录/file.txt");
        for path in [
            "../file",
            "/dir/../file",
            "/dir\\file",
            "/./file",
            "/dir/\0file",
        ] {
            assert!(remote_path(path).is_err(), "{path:?}");
        }
        assert!(required_path("/").is_err());
    }

    #[test]
    #[ignore = "requires a writable Samba fixture specified by NETAPE_SMB_TEST_HOST"]
    fn samba_round_trip() {
        let host = std::env::var("NETAPE_SMB_TEST_HOST").expect("Samba fixture address");
        let auth = json!({ "host": host, "share": "fixture", "username": "fixture", "password": "test-smb-pass" });
        let mut session = SmbSession::default();
        let out = std::sync::Arc::new(std::sync::Mutex::new(std::io::stdout()));
        let mut call =
            |method, params: &Value| dispatch(method, params, &mut session, &out).unwrap();
        assert!(call("list_shares", &auth)["shares"]
            .as_array()
            .unwrap()
            .contains(&json!("fixture")));
        assert_eq!(call("connect", &auth)["cwd"], "/");
        let remote = format!(
            "/round-trip-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let nested = format!("{remote}/nested");
        call("mkdir", &json!({ "path": nested }));
        let root = std::env::temp_dir().join(format!("netape-smb-test-{}", std::process::id()));
        let original = root.join("original");
        let restored = root.join("restored");
        fs::create_dir_all(original.join("子目录")).unwrap();
        let bytes = (0..900_000).map(|i| (i % 251) as u8).collect::<Vec<_>>();
        fs::write(original.join("子目录").join("测试.bin"), &bytes).unwrap();
        fs::write(original.join("empty"), []).unwrap();
        call(
            "upload_dir",
            &json!({ "localDir": original, "remoteBase": nested, "transferId": "up" }),
        );
        let base = format!("{nested}/original");
        call(
            "rename",
            &json!({ "from": format!("{base}/子目录/测试.bin"), "to": format!("{base}/子目录/renamed.bin") }),
        );
        assert_eq!(
            call(
                "stat",
                &json!({ "path": format!("{base}/子目录/renamed.bin") })
            )["size"],
            bytes.len()
        );
        assert_eq!(
            call("list", &json!({ "path": base }))["entries"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        call(
            "download_dir",
            &json!({ "remoteDir": base, "localBase": restored, "transferId": "down" }),
        );
        assert_eq!(
            fs::read(restored.join("original/子目录/renamed.bin")).unwrap(),
            bytes
        );
        assert_eq!(
            fs::metadata(restored.join("original/empty")).unwrap().len(),
            0
        );
        call("remove", &json!({ "path": remote, "isDir": true }));
        assert!(!call("list", &json!({ "path": "/" }))["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["name"] == remote.trim_start_matches('/')));
        call("close", &Value::Null);
        fs::remove_dir_all(root).unwrap();
    }
}

pub(super) fn dispatch(
    method: &str,
    p: &Value,
    session: &mut SmbSession,
    out: &Out,
) -> Result<Value, String> {
    if session.runtime.is_none() {
        session.runtime = Some(
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(message)?,
        );
    }
    session.runtime.as_ref().unwrap().block_on(async {
        match method {
            "connect" => {
                close(&mut session.connection).await;
                let mut client = connect(p).await?;
                let tree = client
                    .connect_share(&child_name(s(p, "share").trim())?)
                    .await
                    .map_err(message)?;
                session.connection = Some(Share { client, tree });
                Ok(json!({ "cwd": "/" }))
            }
            "list_shares" => {
                let mut client = connect(p).await?;
                let shares = client
                    .list_shares()
                    .await
                    .map_err(message)?
                    .into_iter()
                    .map(|share| share.name)
                    .collect::<Vec<_>>();
                Ok(json!({ "shares": shares }))
            }
            "close" => {
                close(&mut session.connection).await;
                Ok(Value::Null)
            }
            _ => {
                session
                    .connection
                    .as_mut()
                    .ok_or("not connected")?
                    .dispatch(method, p, out)
                    .await
            }
        }
    })
}

async fn close(connection: &mut Option<Share>) {
    if let Some(mut share) = connection.take() {
        let _ = share.client.disconnect_share(&share.tree).await;
    }
}

async fn connect(p: &Value) -> Result<SmbClient, String> {
    let host = s(p, "host").trim();
    if host.is_empty() || host.contains(['/', '\\', '@']) {
        return Err("invalid SMB host".into());
    }
    let addr = if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
        format!("[{ip}]:445")
    } else if host.starts_with('[') && host.ends_with(']') {
        format!("{host}:445")
    } else if host.contains(':') {
        host.to_owned()
    } else {
        format!("{host}:445")
    };
    SmbClient::connect(ClientConfig {
        addr,
        username: s(p, "username").trim().into(),
        password: s(p, "password").into(),
        domain: s(p, "domain").trim().into(),
        ..ClientConfig::default()
    })
    .await
    .map_err(message)
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn remote_path(path: &str) -> Result<String, String> {
    let mut parts = Vec::new();
    for part in path.split('/').filter(|part| !part.is_empty()) {
        parts.push(child_name(part)?);
    }
    Ok(parts.join("/"))
}

// Names returned by the server become local filenames on directory downloads.
fn child_name(name: &str) -> Result<String, String> {
    if name.is_empty()
        || name.contains(['/', '\\', '\0'])
        || !matches!(
            Path::new(name).components().next(),
            Some(Component::Normal(_))
        )
    {
        return Err("invalid SMB path component".into());
    }
    Ok(name.into())
}

fn required_path(path: &str) -> Result<String, String> {
    let path = remote_path(path)?;
    if path.is_empty() {
        return Err("the share root cannot be modified".into());
    }
    Ok(path)
}

fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn join(parent: &str, child: &str) -> String {
    if parent.is_empty() {
        child.into()
    } else {
        format!("{parent}/{child}")
    }
}

fn entry(
    name: &str,
    is_dir: bool,
    is_link: bool,
    size: u64,
    modified: Option<SystemTime>,
) -> Value {
    let modified = modified
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_millis() as u64);
    json!({ "name": name, "isDir": is_dir, "isSymlink": is_link, "size": size, "modified": modified })
}

impl Share {
    async fn dispatch(&mut self, method: &str, p: &Value, out: &Out) -> Result<Value, String> {
        match method {
            "list" => {
                let path = remote_path(s(p, "path"))?;
                let mut entries = self.list(&path).await?;
                entries.sort_by(|a, b| {
                    b.is_directory
                        .cmp(&a.is_directory)
                        .then(a.name.cmp(&b.name))
                });
                Ok(json!({ "entries": entries.into_iter().map(|item|
                    entry(&item.name, item.is_directory, item.is_link(), item.size, item.modified.to_system_time())
                ).collect::<Vec<_>>() }))
            }
            "stat" => {
                let path = remote_path(s(p, "path"))?;
                let info = self
                    .client
                    .stat(&mut self.tree, &path)
                    .await
                    .map_err(message)?;
                Ok(entry(
                    basename(&path),
                    info.is_directory,
                    info.is_link(),
                    info.size,
                    info.modified.to_system_time(),
                ))
            }
            "mkdir" => {
                self.create_dirs(&remote_path(s(p, "path"))?).await?;
                Ok(Value::Null)
            }
            "rename" => {
                let from = required_path(s(p, "from"))?;
                let to = required_path(s(p, "to"))?;
                self.client
                    .rename(&self.tree, &from, &to)
                    .await
                    .map_err(message)?;
                Ok(Value::Null)
            }
            "remove" => {
                self.remove(&required_path(s(p, "path"))?).await?;
                Ok(Value::Null)
            }
            "download" | "download_dir" | "upload" | "upload_dir" => {
                self.transfer(method, p, out).await
            }
            _ => Err(format!("unknown method: {method}")),
        }
    }

    async fn list(&mut self, path: &str) -> Result<Vec<DirectoryEntry>, String> {
        let mut entries = self
            .client
            .list_directory(&mut self.tree, path)
            .await
            .map_err(message)?;
        entries.retain(|entry| !matches!(entry.name.as_str(), "." | ".."));
        Ok(entries)
    }

    async fn create_dirs(&mut self, path: &str) -> Result<(), String> {
        let mut current = String::new();
        for name in path.split('/').filter(|name| !name.is_empty()) {
            current = join(&current, name);
            if let Err(error) = self.client.create_directory(&self.tree, &current).await {
                if error.kind() != ErrorKind::AlreadyExists {
                    return Err(message(error));
                }
                let info = self
                    .client
                    .stat(&mut self.tree, &current)
                    .await
                    .map_err(message)?;
                if !info.is_directory || info.is_link() {
                    return Err(format!("{current} is not a regular directory"));
                }
            }
        }
        Ok(())
    }

    async fn remove(&mut self, path: &str) -> Result<(), String> {
        let info = self
            .client
            .stat(&mut self.tree, path)
            .await
            .map_err(message)?;
        if info.is_link() {
            return self
                .client
                .delete_link(&self.tree, path)
                .await
                .map_err(message);
        }
        if !info.is_directory {
            return self
                .client
                .delete_file(&self.tree, path)
                .await
                .map_err(message);
        }
        let mut directories = vec![path.to_string()];
        let mut index = 0;
        while index < directories.len() {
            let parent = directories[index].clone();
            for item in self.list(&parent).await? {
                let child = join(&parent, &child_name(&item.name)?);
                if item.is_link() {
                    self.client
                        .delete_link(&self.tree, &child)
                        .await
                        .map_err(message)?;
                } else if item.is_directory {
                    directories.push(child);
                } else {
                    self.client
                        .delete_file(&self.tree, &child)
                        .await
                        .map_err(message)?;
                }
            }
            index += 1;
        }
        for dir in directories.into_iter().rev() {
            self.client
                .delete_directory(&self.tree, &dir)
                .await
                .map_err(message)?;
        }
        Ok(())
    }

    async fn transfer(&mut self, method: &str, p: &Value, out: &Out) -> Result<Value, String> {
        let upload = method.starts_with("upload");
        let recursive = method.ends_with("_dir");
        let (local, remote) = match method {
            "download_dir" => {
                let remote = required_path(s(p, "remoteDir"))?;
                (Path::new(s(p, "localBase")).join(basename(&remote)), remote)
            }
            "upload_dir" => {
                let local = PathBuf::from(s(p, "localDir"));
                let name = local
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or("invalid local directory")?;
                let remote = join(&remote_path(s(p, "remoteBase"))?, &child_name(name)?);
                (local, remote)
            }
            _ => (
                PathBuf::from(s(p, "localPath")),
                required_path(s(p, "remotePath"))?,
            ),
        };
        let mut files = Vec::new();
        let mut directories = Vec::new();
        let mut pending = vec![(local, remote)];
        while let Some((local, remote)) = pending.pop() {
            let (is_dir, is_link, size) = if upload {
                let meta = fs::symlink_metadata(&local).map_err(message)?;
                if !meta.is_file() && !meta.is_dir() && !meta.is_symlink() {
                    return Err("cannot upload a special file".into());
                }
                (meta.is_dir(), meta.is_symlink(), meta.len())
            } else {
                let info = self
                    .client
                    .stat(&mut self.tree, &remote)
                    .await
                    .map_err(message)?;
                (info.is_directory, info.is_link(), info.size)
            };
            if is_link {
                if recursive && !directories.is_empty() {
                    continue;
                }
                return Err("cannot transfer a symbolic link".into());
            }
            if is_dir {
                if !recursive {
                    return Err("expected a file".into());
                }
                if upload {
                    for item in fs::read_dir(&local).map_err(message)? {
                        let item = item.map_err(message)?;
                        let name = item
                            .file_name()
                            .into_string()
                            .map_err(|_| "invalid local filename")?;
                        pending.push((item.path(), join(&remote, &child_name(&name)?)));
                    }
                } else {
                    for item in self.list(&remote).await? {
                        let name = child_name(&item.name)?;
                        pending.push((local.join(&name), join(&remote, &name)));
                    }
                }
                directories.push((local, remote));
            } else {
                files.push((local, remote, size));
            }
        }
        let total = files.iter().map(|(_, _, size)| size).sum();
        let tid = s(p, "transferId");
        let mut transferred = 0;
        for (local, remote) in directories {
            if upload {
                self.create_dirs(&remote).await?;
            } else {
                fs::create_dir_all(local).map_err(message)?;
            }
        }
        for (local, remote, size) in files {
            let mut file_bytes = 0;
            let mut progress = |bytes: u64| {
                file_bytes += bytes;
                transferred += bytes;
                notify_progress(out, tid, transferred, total);
                if recursive {
                    file_progress(out, tid, &remote, file_bytes, size, false);
                }
            };
            if upload {
                self.upload(&local, &remote, &mut progress).await?;
            } else {
                self.download(&remote, &local, &mut progress).await?;
            }
            if recursive {
                file_progress(out, tid, &remote, file_bytes, size, true);
            }
        }
        notify_progress(out, tid, transferred, total);
        Ok(json!({ "transferred": transferred, "total": total }))
    }

    async fn upload(
        &mut self,
        local: &Path,
        remote: &str,
        progress: &mut impl FnMut(u64),
    ) -> Result<(), String> {
        let mut input = fs::File::open(local).map_err(message)?;
        if let Some((parent, _)) = remote.rsplit_once('/') {
            self.create_dirs(parent).await?;
        }
        let mut writer = self
            .client
            .create_file_writer(&self.tree, remote)
            .await
            .map_err(message)?;
        let mut buffer = vec![0; 256 * 1024];
        loop {
            let count = input.read(&mut buffer).map_err(message)?;
            if count == 0 {
                break;
            }
            writer
                .write_chunk(&buffer[..count])
                .await
                .map_err(message)?;
            progress(count as u64);
        }
        writer.finish().await.map_err(message)?;
        Ok(())
    }

    async fn download(
        &mut self,
        remote: &str,
        local: &Path,
        progress: &mut impl FnMut(u64),
    ) -> Result<(), String> {
        let mut download = self
            .client
            .open_file_download(&self.tree, remote)
            .await
            .map_err(message)?;
        if let Some(parent) = local.parent() {
            fs::create_dir_all(parent).map_err(message)?;
        }
        let mut output = fs::File::create(local).map_err(message)?;
        while let Some(chunk) = download.next_chunk().await {
            let chunk = chunk.map_err(message)?;
            output.write_all(&chunk).map_err(message)?;
            progress(chunk.len() as u64);
        }
        output.flush().map_err(message)
    }
}

fn file_progress(out: &Out, tid: &str, path: &str, transferred: u64, total: u64, done: bool) {
    write_json(
        out,
        &json!({ "method": "file", "params": {
            "transferId": tid, "rel_path": format!("/{path}"), "name": basename(path),
            "done": done, "transferred": transferred, "total": total
        }}),
    );
}
