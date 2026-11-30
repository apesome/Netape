use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use netape_domain::host::{Host, HostManager};

use crate::app_state::AppState;
use crate::plugin::{PluginManager, PluginRuntime, PluginSession};
use crate::sftp::FileEntry;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct S3OpenParams {
    endpoint: String,
    bucket: String,
    region: String,
    addressing: String,
    access_key_id: String,
    secret_access_key: String,
    session_token: String,
    default_dir: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct S3Credentials {
    secret_access_key: String,
    session_token: String,
}

#[derive(Deserialize, Serialize)]
struct SavedCredentials {
    endpoint: String,
    access_key_id: String,
    credentials: S3Credentials,
}

fn credential_entry(host_id: &str) -> Result<keyring::Entry, String> {
    let id = Uuid::parse_str(host_id).map_err(|_| "Invalid S3 host ID")?;
    keyring::Entry::new("Netape.S3", &id.to_string())
        .map_err(|_| "System credential store is unavailable".into())
}

fn read_credentials(entry: &keyring::Entry) -> Result<Option<Vec<u8>>, String> {
    match entry.get_secret() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Cannot read S3 credentials from the system credential store".into()),
    }
}

fn get_saved_host(state: &AppState, host_id: &str) -> Result<Host, String> {
    HostManager::new(&state.store, &state.owner)
        .get(host_id)
        .map_err(|error| error.to_string())?
        .filter(|host| host.protocol == "S3" && !host.deleted)
        .ok_or_else(|| "S3 host not found".into())
}

pub(crate) fn remove_credentials(host_id: &str) {
    if let Ok(entry) = credential_entry(host_id) {
        let _ = entry.delete_credential();
    }
}

fn decode_credentials(bytes: Vec<u8>, host: &Host) -> Result<S3Credentials, String> {
    let saved: SavedCredentials = serde_json::from_slice(&bytes).map_err(|_| {
        "Invalid stored S3 credentials. Enter credentials again in the host settings."
    })?;
    if saved.endpoint != host.host.trim() || saved.access_key_id != host.username.trim() {
        return Err("Enter S3 credentials for the current endpoint and access key ID".into());
    }
    Ok(saved.credentials)
}

#[tauri::command]
pub fn s3_get_host_credentials(
    state: State<'_, AppState>,
    host_id: String,
) -> Result<Option<S3Credentials>, String> {
    let host = get_saved_host(&state, &host_id)?;
    let entry = credential_entry(&host.id)?;
    read_credentials(&entry)?
        .map(|bytes| decode_credentials(bytes, &host))
        .transpose()
}

#[tauri::command]
pub fn s3_save_host(
    state: State<'_, AppState>,
    mut host: Host,
    credentials: Option<S3Credentials>,
) -> Result<(), String> {
    if host.protocol != "S3" {
        return Err("Expected an S3 host".into());
    }
    host.host = host.host.trim().to_owned();
    host.username = host.username.trim().to_owned();
    if host.username.is_empty()
        || host
            .options
            .extras
            .get("s3Bucket")
            .is_none_or(|bucket| bucket.trim().is_empty())
    {
        return Err("An S3 bucket and Access Key ID are required".into());
    }
    host.authentication.password.clear();
    host.options.extras.remove("s3SessionToken");
    let entry = credential_entry(&host.id)?;
    let previous = read_credentials(&entry)?;
    let replaced = credentials.is_some();
    if let Some(credentials) = credentials {
        if credentials.secret_access_key.is_empty() {
            return Err("S3 Secret Access Key is required".into());
        }
        let saved = SavedCredentials {
            endpoint: host.host.clone(),
            access_key_id: host.username.clone(),
            credentials,
        };
        let value = serde_json::to_vec(&saved).map_err(|error| error.to_string())?;
        entry
            .set_secret(&value)
            .map_err(|_| "Cannot save S3 credentials to the system credential store")?;
    } else {
        decode_credentials(
            previous.clone().ok_or("Enter the S3 Secret Access Key")?,
            &host,
        )?;
    }
    let result = HostManager::new(&state.store, &state.owner).add(&host);
    if let Err(error) = result {
        if replaced {
            let restored = match previous {
                Some(value) => entry.set_secret(&value),
                None => entry.delete_credential(),
            };
            if restored.is_err() {
                return Err(format!(
                    "{error}. The previous credentials could not be restored."
                ));
            }
        }
        return Err(error.to_string());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct S3OpenResult {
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
            owner: String::new(),
            permissions: String::new(),
        }
    }
}

#[tauri::command]
pub async fn s3_open_host(
    app: AppHandle,
    mgr: State<'_, PluginManager>,
    runtime: State<'_, PluginRuntime>,
    state: State<'_, AppState>,
    host_id: String,
) -> Result<S3OpenResult, String> {
    let host = get_saved_host(&state, &host_id)?;
    let entry = credential_entry(&host.id)?;
    let credentials = read_credentials(&entry)?
        .ok_or("Enter the S3 credentials in this device's host settings")?;
    let credentials = decode_credentials(credentials, &host)?;
    let option = |key: &str| host.options.extras.get(key).cloned().unwrap_or_default();
    let params = S3OpenParams {
        endpoint: host.host.clone(),
        bucket: option("s3Bucket"),
        region: option("s3Region"),
        addressing: option("s3Addressing"),
        default_dir: option("s3Prefix"),
        access_key_id: host.username,
        secret_access_key: credentials.secret_access_key,
        session_token: credentials.session_token,
    };
    let id = Uuid::new_v4().to_string();
    let session = mgr.spawn_transfer("S3", app, "s3://".to_string(), id.clone())?;
    let response = match session.call("connect", json!(params)).await {
        Ok(response) => response,
        Err(error) => {
            session.shutdown();
            return Err(error);
        }
    };
    let home_dir = response
        .get("cwd")
        .and_then(Value::as_str)
        .unwrap_or("/")
        .to_owned();
    runtime.insert(id.clone(), session);
    Ok(S3OpenResult {
        sftp_id: id,
        home_dir,
    })
}

fn session(runtime: &PluginRuntime, id: &str) -> Result<Arc<PluginSession>, String> {
    runtime.get(id).ok_or_else(|| "S3 session not found".into())
}

#[tauri::command]
pub async fn s3_list_dir(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<Vec<FileEntry>, String> {
    #[derive(Deserialize)]
    struct List {
        entries: Vec<Entry>,
    }
    let value = session(&runtime, &sftp_id)?
        .call("list", json!({ "path": path }))
        .await?;
    let list: List = serde_json::from_value(value).map_err(|error| error.to_string())?;
    Ok(list
        .entries
        .into_iter()
        .map(|entry| {
            // S3 can contain both an object "a" and a prefix "a/".
            let suffix = if entry.is_dir { "/" } else { "" };
            let path = format!("{}/{}{suffix}", path.trim_end_matches('/'), entry.name);
            entry.with_path(path)
        })
        .collect())
}

#[tauri::command]
pub async fn s3_stat(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<FileEntry, String> {
    let value = session(&runtime, &sftp_id)?
        .call("stat", json!({ "path": path }))
        .await?;
    let entry: Entry = serde_json::from_value(value).map_err(|error| error.to_string())?;
    Ok(entry.with_path(path))
}

#[tauri::command]
pub async fn s3_mkdir(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<(), String> {
    session(&runtime, &sftp_id)?
        .call("mkdir", json!({ "path": path }))
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn s3_create_file(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
) -> Result<(), String> {
    session(&runtime, &sftp_id)?
        .call("create_file", json!({ "path": path }))
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn s3_rename(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    src: String,
    dst: String,
) -> Result<(), String> {
    session(&runtime, &sftp_id)?
        .call("rename", json!({ "from": src, "to": dst }))
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn s3_remove(
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    session(&runtime, &sftp_id)?
        .call("remove", json!({ "path": path, "isDir": is_dir }))
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn s3_close(runtime: State<'_, PluginRuntime>, sftp_id: String) -> Result<(), String> {
    if let Some(session) = runtime.remove(&sftp_id) {
        session.shutdown();
    }
    Ok(())
}

#[tauri::command]
pub async fn s3_download(
    app: AppHandle,
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<String, String> {
    transfer(
        app,
        session(&runtime, &sftp_id)?,
        "download",
        remote_path,
        local_path,
        transfer_id,
    )
}

#[tauri::command]
pub async fn s3_upload(
    app: AppHandle,
    runtime: State<'_, PluginRuntime>,
    sftp_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<String, String> {
    transfer(
        app,
        session(&runtime, &sftp_id)?,
        "upload",
        remote_path,
        local_path,
        transfer_id,
    )
}

fn transfer(
    app: AppHandle,
    session: Arc<PluginSession>,
    method: &'static str,
    remote_path: String,
    local_path: String,
    id: String,
) -> Result<String, String> {
    let event_id = id.clone();
    tokio::spawn(async move {
        let params =
            json!({ "remotePath": remote_path, "localPath": local_path, "transferId": event_id });
        match session.call(method, params).await {
            Ok(value) => {
                let _ = app.emit(&format!("s3://done/{event_id}"), value);
            }
            Err(error) => {
                let _ = app.emit(&format!("s3://error/{event_id}"), error);
            }
        }
    });
    Ok(id)
}
