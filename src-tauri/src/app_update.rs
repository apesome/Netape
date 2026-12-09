use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Manager, ResourceId, Webview};
use tauri_plugin_updater::{Config, UpdaterExt};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateSource {
    Cnb,
    Github,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    rid: ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    raw_json: serde_json::Value,
}

#[tauri::command]
pub async fn app_update_check(
    webview: Webview,
    source: UpdateSource,
) -> Result<Option<UpdateMetadata>, String> {
    let config = webview
        .config()
        .plugins
        .0
        .get("updater")
        .ok_or("Missing updater configuration")?;
    let config: Config = serde_json::from_value(config.clone()).map_err(|err| err.to_string())?;
    let endpoints = config
        .endpoints
        .into_iter()
        .filter(|url| match source {
            UpdateSource::Cnb => url.host_str() == Some("cnb.cool"),
            UpdateSource::Github => {
                matches!(url.host_str(), Some("apesome.github.io" | "github.com"))
            }
        })
        .collect::<Vec<_>>();
    if endpoints.is_empty() {
        return Err("No endpoints configured for the update source".into());
    }
    let updater = webview
        .updater_builder()
        .endpoints(endpoints)
        .and_then(|builder| builder.timeout(Duration::from_secs(12)).build())
        .map_err(|err| err.to_string())?;
    let update = updater.check().await.map_err(|err| err.to_string())?;
    Ok(update.map(|update| UpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}
