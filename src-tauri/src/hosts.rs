use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::Path;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use netape_domain::host::{AuthenticationType, Host, HostManager};
use netape_store::model::DataType;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

use crate::app_state::AppState;

mod formats;

#[cfg(test)]
mod import_tests;

const MAX_BACKUP_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct HostBackup {
    version: u32,
    hosts: Vec<Host>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    dependencies: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupScope {
    protocol: String,
    folder_id: String,
}

fn host_protocol(host: &Host) -> &str {
    if host.is_folder() {
        if host.owner_type.is_empty() {
            "SSH"
        } else {
            &host.owner_type
        }
    } else {
        &host.protocol
    }
}

fn validate_scope(scope: &BackupScope, hosts: &[Host]) -> Result<(), String> {
    if scope.folder_id == "0"
        || hosts.iter().any(|host| {
            host.id == scope.folder_id
                && !host.deleted
                && host.is_folder()
                && host_protocol(host) == scope.protocol
        })
    {
        Ok(())
    } else {
        Err("Backup folder no longer exists in this category".into())
    }
}

// A protocol category includes its root entries. A folder exports its contents.
// Jump hosts outside the selection travel with the backup as root entries.
fn scoped_hosts(hosts: Vec<Host>, scope: &BackupScope) -> (Vec<Host>, HashSet<String>) {
    let mut children: HashMap<&str, Vec<&Host>> = HashMap::new();
    let available: HashMap<_, _> = hosts
        .iter()
        .filter(|host| !host.deleted && !host.is_temporary())
        .map(|host| (host.id.as_str(), host))
        .collect();
    for host in hosts
        .iter()
        .filter(|host| available.contains_key(host.id.as_str()))
    {
        if host_protocol(host) == scope.protocol {
            let parent = available
                .get(host.parent_id.as_str())
                .filter(|parent| parent.is_folder() && host_protocol(parent) == scope.protocol);
            children
                .entry(parent.map_or("0", |parent| parent.id.as_str()))
                .or_default()
                .push(host);
        }
    }
    let mut primary = HashSet::new();
    let mut parents = vec![scope.folder_id.as_str()];
    while let Some(parent) = parents.pop() {
        for host in children.get(parent).into_iter().flatten() {
            if host.id != scope.folder_id && primary.insert(host.id.clone()) && host.is_folder() {
                parents.push(&host.id);
            }
        }
    }

    let mut included = primary.clone();
    let mut pending: Vec<_> = primary.iter().map(String::as_str).collect();
    while let Some(id) = pending.pop() {
        for jump in &available[id].options.jump_hosts {
            if available
                .get(jump.as_str())
                .is_some_and(|host| !host.is_folder())
                && included.insert(jump.clone())
            {
                pending.push(jump);
            }
        }
    }
    let selected = hosts
        .into_iter()
        .filter(|host| included.contains(&host.id))
        .map(|mut host| {
            if !primary.contains(&host.id) || !primary.contains(&host.parent_id) {
                host.parent_id = "0".into();
            }
            host.options.jump_hosts.retain(|id| included.contains(id));
            host
        })
        .collect();
    (selected, primary)
}

fn portable_host(host: &mut Host) {
    host.authentication.password.clear();
    if host.authentication.auth_type == AuthenticationType::PublicKey {
        // The saved value refers to a key in this device's key manager.
        host.authentication.auth_type = AuthenticationType::Password;
    }
    host.proxy.password.clear();
    host.options.login_scripts.clear();
    host.options.startup_command.clear();
    host.options.env.clear();
    host.options.extras.retain(|key, _| {
        matches!(
            key.as_str(),
            "smbDomain"
                | "smbShare"
                | "s3Bucket"
                | "s3Region"
                | "s3Prefix"
                | "s3Addressing"
                | "wslDistro"
                | "ownerProtocol"
        )
    });
}

#[tauri::command]
pub fn host_write_import_template(
    path: String,
    format: formats::ImportFormat,
) -> Result<(), String> {
    let (_, content) = formats::template(format);
    write_backup(&path, content.as_bytes())
}

#[tauri::command]
pub fn host_export_backup(
    path: String,
    scope: Option<BackupScope>,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let mut hosts = host_list(state)?;
    let mut dependencies = Vec::new();
    if let Some(scope) = scope {
        validate_scope(&scope, &hosts)?;
        let (selected, primary) = scoped_hosts(hosts, &scope);
        dependencies = selected
            .iter()
            .filter(|host| !primary.contains(&host.id))
            .map(|host| host.id.clone())
            .collect();
        hosts = selected;
    }
    hosts.iter_mut().for_each(portable_host);
    let count = hosts.len();
    let bytes = serde_json::to_vec_pretty(&HostBackup {
        version: 1,
        hosts,
        dependencies,
    })
    .map_err(|error| error.to_string())?;
    write_backup(&path, &bytes)?;
    Ok(count)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostImportPreview {
    fingerprint: String,
    rows: Vec<HostImportRow>,
    skipped: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostImportRow {
    name: String,
    protocol: String,
    host: String,
    port: u16,
    username: String,
    group: Vec<String>,
    dependency: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostImportSource {
    paths: Vec<String>,
    format: formats::ImportFormat,
    scope: BackupScope,
}

fn write_backup(path: &str, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() as u64 > MAX_BACKUP_BYTES {
        return Err("Host export is too large".into());
    }
    let path = Path::new(path);
    let directory = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|error| error.to_string())?;
    file.persist(path)
        .map_err(|error| error.error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn host_export_csv(
    path: String,
    scope: BackupScope,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let hosts = host_list(state)?;
    validate_scope(&scope, &hosts)?;
    let (mut hosts, primary) = scoped_hosts(hosts, &scope);
    // CSV lists the selected branch. JSON also preserves jump host links and dependencies.
    hosts.retain(|host| primary.contains(&host.id));
    let (data, count) = formats::encode_csv(&hosts)?;
    write_backup(&path, &data)?;
    Ok(count)
}

fn read_import_source(
    source: &HostImportSource,
) -> Result<(Vec<(String, Vec<u8>)>, String), String> {
    if source.paths.is_empty()
        || source.paths.len() > 1024
        || (matches!(source.format, formats::ImportFormat::Json) && source.paths.len() != 1)
    {
        return Err("Select a valid number of session files".into());
    }
    let mut remaining = MAX_BACKUP_BYTES;
    let mut files = Vec::new();
    let mut digest = Sha256::new();
    digest.update(
        serde_json::to_vec(&(source.format, &source.scope, &source.paths))
            .map_err(|error| error.to_string())?,
    );
    for path in &source.paths {
        let file = std::fs::File::open(path).map_err(|error| error.to_string())?;
        if !file
            .metadata()
            .map_err(|error| error.to_string())?
            .is_file()
        {
            return Err("Select regular session files".into());
        }
        let mut bytes = Vec::new();
        file.take(remaining + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        remaining = remaining
            .checked_sub(bytes.len() as u64)
            .ok_or("Session files exceed 8 MB in total")?;
        digest.update((bytes.len() as u64).to_le_bytes());
        digest.update(&bytes);
        files.push((path.clone(), bytes));
    }
    Ok((files, URL_SAFE_NO_PAD.encode(digest.finalize())))
}

fn folder_path<'a>(
    host: &'a Host,
    indexed: &HashMap<&str, &'a Host>,
) -> Result<Vec<String>, String> {
    let mut path = Vec::new();
    let mut parent = host.parent_id.as_str();
    while parent != "0" && !parent.is_empty() {
        let folder = indexed
            .get(parent)
            .filter(|folder| folder.is_folder())
            .ok_or("Host backup refers to a missing folder")?;
        if path.len() == 64 {
            return Err("Host backup contains a folder cycle or more than 64 group levels".into());
        }
        path.push(folder.name.clone());
        parent = &folder.parent_id;
    }
    path.reverse();
    Ok(path)
}

fn prepare_import(
    format: formats::ImportFormat,
    files: &[(String, Vec<u8>)],
    scope: &BackupScope,
) -> Result<(Vec<Host>, Vec<HostImportRow>, usize), String> {
    let formats::ParsedHosts {
        backup,
        mut skipped,
    } = formats::parse(format, files)?;
    if backup.hosts.len() > 20_000 {
        return Err("Session files contain more than 20,000 entries".into());
    }
    let mut ids = HashSet::new();
    for host in &backup.hosts {
        if host.id.is_empty() || host.id == "0" || !ids.insert(host.id.as_str()) {
            return Err("Host backup contains invalid or duplicate IDs".into());
        }
    }
    let category = BackupScope {
        protocol: scope.protocol.clone(),
        folder_id: "0".into(),
    };
    let original_count = backup.hosts.iter().filter(|host| !host.is_folder()).count();
    let (mut hosts, mut primary) = scoped_hosts(backup.hosts, &category);
    skipped += original_count - hosts.iter().filter(|host| !host.is_folder()).count();
    for id in backup.dependencies {
        primary.remove(&id);
    }

    let indexed: HashMap<_, _> = hosts.iter().map(|host| (host.id.as_str(), host)).collect();
    let rows = hosts
        .iter()
        .map(|host| {
            Ok(HostImportRow {
                name: host.name.clone(),
                protocol: host.protocol.clone(),
                host: host.host.clone(),
                port: host.port,
                username: host.username.clone(),
                group: folder_path(host, &indexed)?,
                dependency: !primary.contains(&host.id),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let remap: HashMap<_, _> = hosts
        .iter()
        .map(|host| (host.id.clone(), Uuid::new_v4().to_string()))
        .collect();
    for host in &mut hosts {
        portable_host(host);
        host.parent_id = remap.get(&host.parent_id).cloned().unwrap_or_else(|| {
            if primary.contains(&host.id) {
                scope.folder_id.clone()
            } else {
                "0".into()
            }
        });
        host.options.jump_hosts = host
            .options
            .jump_hosts
            .iter()
            .filter_map(|id| remap.get(id).cloned())
            .collect();
        host.id = remap[&host.id].clone();
    }
    Ok((hosts, rows, skipped))
}

#[tauri::command]
pub async fn host_preview_import(
    source: HostImportSource,
    state: State<'_, AppState>,
) -> Result<HostImportPreview, String> {
    let local = HostManager::new(&state.store, &state.owner)
        .hosts()
        .map_err(|error| error.to_string())?;
    validate_scope(&source.scope, &local)?;
    let (files, fingerprint) = read_import_source(&source)?;
    let (_, rows, skipped) = prepare_import(source.format, &files, &source.scope)?;
    Ok(HostImportPreview {
        fingerprint,
        rows,
        skipped,
    })
}

#[tauri::command]
pub async fn host_import_backup(
    source: HostImportSource,
    fingerprint: String,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let local = HostManager::new(&state.store, &state.owner)
        .hosts()
        .map_err(|error| error.to_string())?;
    validate_scope(&source.scope, &local)?;
    let (files, current) = read_import_source(&source)?;
    if current != fingerprint {
        return Err("The session files changed. Preview them again before importing.".into());
    }
    let (hosts, _, _) = prepare_import(source.format, &files, &source.scope)?;
    if hosts.is_empty() {
        return Ok(0);
    }
    let rows: Vec<_> = hosts
        .into_iter()
        .map(|mut host| {
            host.owner_id.clone_from(&state.owner.id);
            host.creator_id.clone_from(&state.owner.id);
            if !host.is_folder() {
                host.owner_type = state.owner.owner_type.to_string();
            }
            host.deleted = false;
            (host.id.clone(), host)
        })
        .collect();
    state
        .store
        .insert_objects(&rows, &state.owner, DataType::Host)
        .map_err(|error| error.to_string())?;
    Ok(rows.len())
}
#[tauri::command]
pub fn host_list(state: State<'_, AppState>) -> Result<Vec<Host>, String> {
    HostManager::new(&state.store, &state.owner)
        .hosts()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn host_save(host: Host, state: State<'_, AppState>) -> Result<(), String> {
    if host.protocol == "WebDAV" && !host.authentication.password.is_empty() {
        return Err("Save the WebDAV password through the WebDAV host settings".into());
    }
    HostManager::new(&state.store, &state.owner)
        .add(&host)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn host_reorder(ids: Vec<String>, state: State<'_, AppState>) -> Result<(), String> {
    HostManager::new(&state.store, &state.owner)
        .reorder(&ids)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn host_move(
    id: String,
    parent_id: String,
    ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    HostManager::new(&state.store, &state.owner)
        .move_to(&id, &parent_id, &ids)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn host_remove(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let hosts = HostManager::new(&state.store, &state.owner);
    let previous = hosts.get(&id).map_err(|e| e.to_string())?;
    hosts.remove(&id).map_err(|e| e.to_string())?;
    match previous.as_ref().map(|host| host.protocol.as_str()) {
        Some("S3") => crate::s3::remove_credentials(&id),
        Some("WebDAV") => crate::webdav::remove_credentials(&id),
        _ => {}
    }
    Ok(())
}
