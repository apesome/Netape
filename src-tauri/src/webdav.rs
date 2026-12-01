use crate::app_state::AppState;
use crate::plugin::{PluginManager, PluginRuntime};
use crate::sftp::FileEntry;
use netape_domain::host::{Host, HostManager};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
struct Credentials {
    endpoint: String,
    username: String,
    password: String,
}

fn credential_entry(id: &str) -> Result<keyring::Entry, String> {
    let id = Uuid::parse_str(id).map_err(|_| "Invalid WebDAV host ID")?;
    keyring::Entry::new("Netape.WebDAV", &id.to_string())
        .map_err(|_| "System credential store is unavailable".into())
}

fn read_secret(entry: &keyring::Entry) -> Result<Option<Vec<u8>>, String> {
    match entry.get_secret() {
        Ok(bytes) => Ok(Some(bytes)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Cannot read WebDAV credentials from the system credential store".into()),
    }
}

fn delete_secret(entry: &keyring::Entry) -> Result<(), keyring::Error> {
    match entry.delete_credential() {
        Err(keyring::Error::NoEntry) => Ok(()),
        other => other,
    }
}

pub(crate) fn remove_credentials(id: &str) {
    if let Ok(entry) = credential_entry(id) {
        let _ = delete_secret(&entry);
    }
}

fn matching_credentials(secret: Option<&[u8]>, host: &Host) -> Result<Credentials, String> {
    secret
        .and_then(|bytes| serde_json::from_slice::<Credentials>(bytes).ok())
        .filter(|saved| saved.endpoint == host.host && saved.username == host.username)
        .ok_or_else(|| {
            "Enter WebDAV credentials for this endpoint and username in the host settings".into()
        })
}

#[tauri::command]
pub fn webdav_save_host(
    state: State<'_, AppState>,
    mut host: Host,
    password: String,
) -> Result<(), String> {
    if host.protocol != "WebDAV" || host.is_folder() {
        return Err("Expected a WebDAV host".into());
    }
    host.host = host.host.trim().into();
    host.username = host.username.trim().into();
    host.authentication.password.clear();
    let hosts = HostManager::new(&state.store, &state.owner);
    if host.username.is_empty() {
        if !password.is_empty() {
            return Err("Enter a username with the WebDAV password".into());
        }
        hosts.add(&host).map_err(|error| error.to_string())?;
        remove_credentials(&host.id);
        return Ok(());
    }
    let entry = credential_entry(&host.id)?;
    let previous = read_secret(&entry)?;
    if password.is_empty() {
        matching_credentials(previous.as_deref(), &host)?;
        return hosts.add(&host).map_err(|error| error.to_string());
    }
    let saved = Credentials {
        endpoint: host.host.clone(),
        username: host.username.clone(),
        password,
    };
    let bytes = serde_json::to_vec(&saved).map_err(|error| error.to_string())?;
    entry
        .set_secret(&bytes)
        .map_err(|_| "Cannot save WebDAV credentials to the system credential store")?;
    if let Err(error) = hosts.add(&host) {
        let restored = match previous {
            Some(bytes) => entry.set_secret(&bytes),
            None => delete_secret(&entry),
        };
        if restored.is_err() {
            return Err(format!(
                "{error}. The previous credentials could not be restored."
            ));
        }
        return Err(error.to_string());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct OpenResult {
    sftp_id: String,
    home_dir: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    is_dir: bool,
    size: u64,
    modified: u64,
}

impl Entry {
    fn with_path(self, path: String) -> FileEntry {
        FileEntry {
            name: self.name,
            path,
            is_dir: self.is_dir,
            is_file: !self.is_dir,
            is_symlink: false,
            size: self.size,
            modified: self.modified,
            permissions: String::new(),
            owner: String::new(),
        }
    }
}

async fn call(
    runtime: &PluginRuntime,
    id: &str,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    runtime
        .get(id)
        .ok_or("WebDAV session not found")?
        .call(method, params)
        .await
}

#[tauri::command]
pub async fn webdav_open_host(
    app: AppHandle,
    mgr: State<'_, PluginManager>,
    runtime: State<'_, PluginRuntime>,
    state: State<'_, AppState>,
    host_id: String,
) -> Result<OpenResult, String> {
    let host = HostManager::new(&state.store, &state.owner)
        .get(&host_id)
        .map_err(|error| error.to_string())?
        .filter(|host| host.protocol == "WebDAV" && !host.deleted && !host.is_folder())
        .ok_or("WebDAV host not found")?;
    let params = if host.username.is_empty() {
        Credentials {
            endpoint: host.host,
            username: String::new(),
            password: String::new(),
        }
    } else {
        let secret = read_secret(&credential_entry(&host.id)?)?;
        matching_credentials(secret.as_deref(), &host)?
    };
    let id = Uuid::new_v4().to_string();
    let session = mgr.spawn_transfer("WebDAV", app, "webdav://".into(), id.clone())?;
    if let Err(error) = session.call("connect", json!(params)).await {
        session.shutdown();
        return Err(error);
    }
    runtime.insert(id.clone(), session);
    Ok(OpenResult {
        sftp_id: id,
        home_dir: "/".into(),
    })
}

#[tauri::command]
pub async fn webdav_list_dir(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<Vec<FileEntry>, String> {
    #[derive(Deserialize)]
    struct Listing {
        entries: Vec<Entry>,
    }
    let value = call(&runtime, &sftp_id, "list", json!({ "path": path })).await?;
    let listing: Listing = serde_json::from_value(value).map_err(|error| error.to_string())?;
    Ok(listing
        .entries
        .into_iter()
        .map(|entry| {
            let path = format!("{}/{}", path.trim_end_matches('/'), entry.name);
            entry.with_path(path)
        })
        .collect())
}

#[tauri::command]
pub async fn webdav_stat(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<FileEntry, String> {
    let value = call(&runtime, &sftp_id, "stat", json!({ "path": path })).await?;
    let entry: Entry = serde_json::from_value(value).map_err(|error| error.to_string())?;
    Ok(entry.with_path(path))
}

#[tauri::command]
pub async fn webdav_mkdir(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<(), String> {
    call(&runtime, &sftp_id, "mkdir", json!({ "path": path }))
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn webdav_create_file(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<(), String> {
    call(&runtime, &sftp_id, "create_file", json!({ "path": path }))
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn webdav_rename(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    src: String,
    dst: String,
) -> Result<(), String> {
    call(
        &runtime,
        &sftp_id,
        "rename",
        json!({ "from": src, "to": dst }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub async fn webdav_remove(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    call(
        &runtime,
        &sftp_id,
        "remove",
        json!({ "path": path, "isDir": is_dir }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub async fn webdav_close(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
) -> Result<(), String> {
    if let Some(session) = runtime.remove(&sftp_id) {
        session.shutdown();
    }
    Ok(())
}

#[tauri::command]
pub async fn webdav_download(
    app: AppHandle,
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<String, String> {
    transfer(
        app,
        &runtime,
        sftp_id,
        "download",
        remote_path,
        local_path,
        transfer_id,
    )
}

#[tauri::command]
pub async fn webdav_upload(
    app: AppHandle,
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<String, String> {
    transfer(
        app,
        &runtime,
        sftp_id,
        "upload",
        remote_path,
        local_path,
        transfer_id,
    )
}

fn transfer(
    app: AppHandle,
    runtime: &PluginRuntime,
    sftp_id: String,
    method: &'static str,
    remote_path: String,
    local_path: String,
    id: String,
) -> Result<String, String> {
    let session = runtime.get(&sftp_id).ok_or("WebDAV session not found")?;
    let event_id = id.clone();
    tokio::spawn(async move {
        let params =
            json!({"remotePath": remote_path, "localPath": local_path, "transferId": event_id});
        match session.call(method, params).await {
            Ok(value) => {
                let _ = app.emit(&format!("webdav://done/{event_id}"), value);
            }
            Err(error) => {
                let _ = app.emit(&format!("webdav://error/{event_id}"), error);
            }
        }
    });
    Ok(id)
}
