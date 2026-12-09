use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, State};

use crate::plugin::{PluginRuntime, PluginSession};
use crate::sftp::{check_pause, PauseState};
use netape_protocol::download_file::{finish_download, stage_download};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    is_dir: bool,
    #[serde(default)]
    is_symlink: bool,
}

#[derive(Deserialize)]
struct Listing {
    entries: Vec<Entry>,
}

#[derive(Clone, Serialize)]
struct Progress {
    transferred: u64,
    total: u64,
}

fn child_path(base: &str, name: &str) -> Result<String, String> {
    if name.is_empty()
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
        || !matches!(
            Path::new(name).components().next(),
            Some(Component::Normal(_))
        )
        || name.ends_with(['.', ' '])
    {
        return Err(format!("Unsupported file name: {name:?}"));
    }
    #[cfg(windows)]
    {
        let stem = name
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        }) {
            return Err(format!("Reserved file name: {name:?}"));
        }
    }
    Ok(format!("{}/{name}", base.trim_end_matches('/')))
}

async fn list(session: &PluginSession, path: &str) -> Result<Vec<Entry>, String> {
    let result = session.call("list", json!({ "path": path })).await?;
    let listing: Listing = serde_json::from_value(result).map_err(|error| error.to_string())?;
    Ok(listing.entries)
}

async fn ensure_local_dir(path: &Path) -> Result<(), String> {
    match tokio::fs::symlink_metadata(path).await {
        Ok(metadata) if metadata.file_type().is_dir() => Ok(()),
        Ok(_) => Err(format!(
            "Destination is not a regular directory: {}",
            path.display()
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => tokio::fs::create_dir(path)
            .await
            .map_err(|error| error.to_string()),
        Err(error) => Err(error.to_string()),
    }
}

async fn ensure_remote_dir(session: &PluginSession, path: &str) -> Result<Vec<Entry>, String> {
    if session.event_prefix == "s3://" {
        let entries = list(session, path).await?;
        if entries.is_empty() {
            session.call("mkdir", json!({ "path": path })).await?;
        }
        return Ok(entries);
    }
    if let Ok(entries) = list(session, path).await {
        return Ok(entries);
    }
    session.call("mkdir", json!({ "path": path })).await?;
    list(session, path).await
}

#[tauri::command]
pub async fn plugin_transfer_directory(
    app: AppHandle,
    runtime: State<'_, PluginRuntime>,
    pause_state: State<'_, Arc<PauseState>>,
    sftp_id: String,
    transfer_id: String,
    remote_path: String,
    local_path: PathBuf,
    upload: bool,
) -> Result<(), String> {
    let session = runtime.get(&sftp_id).ok_or("Plugin session closed")?;
    let prefix = session.event_prefix.clone();
    if !matches!(prefix.as_str(), "ftp://" | "s3://" | "webdav://") {
        return Err("Unsupported plugin directory transfer".into());
    }
    let (paused, notify) = pause_state.register(&transfer_id);
    let pause_state = Arc::clone(&pause_state);
    tokio::spawn(async move {
        let result: Result<Progress, String> = async {
            let mut directories = vec![(local_path, remote_path, 0)];
            let mut completed = 0;
            let mut count = 0usize;
            while let Some((local, remote, depth)) = directories.pop() {
                if depth > 64 {
                    return Err("Directory tree exceeds 64 levels".into());
                }
                check_pause(&paused, &notify).await;
                if upload {
                    let metadata = tokio::fs::symlink_metadata(&local)
                        .await
                        .map_err(|error| error.to_string())?;
                    if !metadata.file_type().is_dir() {
                        return Err(format!(
                            "Source is not a regular directory: {}",
                            local.display()
                        ));
                    }
                    let existing = ensure_remote_dir(&session, &remote).await?;
                    let mut entries = tokio::fs::read_dir(&local)
                        .await
                        .map_err(|error| error.to_string())?;
                    while let Some(entry) = entries
                        .next_entry()
                        .await
                        .map_err(|error| error.to_string())?
                    {
                        count += 1;
                        if count > 100_000 {
                            return Err("Directory tree exceeds 100,000 entries".into());
                        }
                        let file_type =
                            entry.file_type().await.map_err(|error| error.to_string())?;
                        if !file_type.is_dir() && !file_type.is_file() {
                            continue;
                        }
                        let name = entry
                            .file_name()
                            .into_string()
                            .map_err(|_| "File name is not valid UTF-8")?;
                        let target = child_path(&remote, &name)?;
                        if existing.iter().any(|other| {
                            other.name == name
                                && (!file_type.is_dir() || !other.is_dir || other.is_symlink)
                        }) {
                            return Err(format!("Destination already exists: {target}"));
                        }
                        if file_type.is_dir() {
                            directories.push((entry.path(), target, depth + 1));
                        } else {
                            check_pause(&paused, &notify).await;
                            let size = entry
                                .metadata()
                                .await
                                .map_err(|error| error.to_string())?
                                .len();
                            session
                                .call(
                                    "upload",
                                    json!({
                                        "remotePath": target, "localPath": entry.path(),
                                        "transferId": uuid::Uuid::new_v4().to_string(),
                                    }),
                                )
                                .await?;
                            completed += size;
                        }
                    }
                } else {
                    let entries = list(&session, &remote).await?;
                    ensure_local_dir(&local).await?;
                    for entry in entries {
                        count += 1;
                        if count > 100_000 {
                            return Err("Directory tree exceeds 100,000 entries".into());
                        }
                        if entry.is_symlink || matches!(entry.name.as_str(), "." | "..") {
                            continue;
                        }
                        let source = child_path(&remote, &entry.name)?;
                        let target = local.join(&entry.name);
                        if entry.is_dir {
                            directories.push((target, source, depth + 1));
                        } else {
                            check_pause(&paused, &notify).await;
                            if target.symlink_metadata().is_ok() {
                                return Err(format!(
                                    "Destination already exists: {}",
                                    target.display()
                                ));
                            }
                            let staged = stage_download(&target)?;
                            session
                                .call(
                                    "download",
                                    json!({
                                        "remotePath": source, "localPath": staged.path(),
                                        "transferId": uuid::Uuid::new_v4().to_string(),
                                    }),
                                )
                                .await?;
                            let downloaded = std::fs::File::open(staged.path())
                                .map_err(|error| error.to_string())?;
                            let size = downloaded
                                .metadata()
                                .map_err(|error| error.to_string())?
                                .len();
                            downloaded.sync_all().map_err(|error| error.to_string())?;
                            finish_download(staged, &target, false)?;
                            completed += size;
                        }
                    }
                }
                let _ = app.emit(
                    &format!("{prefix}progress/{transfer_id}"),
                    Progress {
                        transferred: completed,
                        total: 0,
                    },
                );
            }
            Ok(Progress {
                transferred: completed,
                total: completed,
            })
        }
        .await;
        pause_state.remove(&transfer_id);
        match result {
            Ok(progress) => {
                let _ = app.emit(&format!("{prefix}done/{transfer_id}"), progress);
            }
            Err(error) => {
                let _ = app.emit(&format!("{prefix}error/{transfer_id}"), error);
            }
        }
    });
    Ok(())
}
