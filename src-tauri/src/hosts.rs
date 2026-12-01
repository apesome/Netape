use netape_domain::host::{Host, HostManager};
use tauri::State;

use crate::app_state::AppState;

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
    HostManager::new(&state.store, &state.owner).reorder(&ids).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn host_move(id: String, parent_id: String, ids: Vec<String>, state: State<'_, AppState>) -> Result<(), String> {
    HostManager::new(&state.store, &state.owner).move_to(&id, &parent_id, &ids).map_err(|error| error.to_string())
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
