use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use encoding_rs::Encoding;
use netape_domain::host::SerialComm;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex as AsyncMutex;
use uuid::Uuid;

use crate::encoding::{charset_for, encode_input, is_utf8};
use crate::plugin::{PluginManager, PluginSession};

struct SerialSession {
    plugin: Arc<PluginSession>,
    charset: &'static Encoding,
    write_lock: Arc<AsyncMutex<()>>,
    reading: bool,
}

#[derive(Default)]
pub struct SerialState {
    sessions: Mutex<HashMap<String, SerialSession>>,
}

#[derive(Deserialize)]
pub struct ConnectParams {
    port: String,
    settings: SerialComm,
    encoding: Option<String>,
}

fn spawn(app: AppHandle, mgr: &PluginManager, id: &str) -> Result<Arc<PluginSession>, String> {
    mgr.spawn_protocol(
        "terminal",
        "Serial",
        app,
        "serial-plugin://".into(),
        id.into(),
    )
}

#[tauri::command]
pub async fn serial_ports(
    app: AppHandle,
    mgr: State<'_, PluginManager>,
) -> Result<Vec<String>, String> {
    let plugin = spawn(app, &mgr, &Uuid::new_v4().to_string())?;
    let response = tokio::time::timeout(Duration::from_secs(5), plugin.call("ports", Value::Null))
        .await
        .map_err(|_| "Serial port scan timed out")??;
    serde_json::from_value(response).map_err(|_| "Invalid serial port list".into())
}

#[tauri::command]
pub async fn serial_connect(
    app: AppHandle,
    mgr: State<'_, PluginManager>,
    state: State<'_, SerialState>,
    params: ConnectParams,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let plugin = spawn(app, &mgr, &id)?;
    let settings = params.settings;
    tokio::time::timeout(
        Duration::from_secs(10),
        plugin.call(
            "connect",
            json!({
                "port": params.port,
                "baudRate": settings.baud_rate,
                "dataBits": settings.data_bits,
                "stopBits": settings.stop_bits,
                "parity": settings.parity,
                "flowControl": settings.flow_control,
            }),
        ),
    )
    .await
    .map_err(|_| "Opening the serial port timed out")??;

    state.sessions.lock().unwrap().insert(
        id.clone(),
        SerialSession {
            plugin,
            charset: charset_for(params.encoding.as_deref()),
            write_lock: Arc::new(AsyncMutex::new(())),
            reading: false,
        },
    );
    Ok(id)
}

#[tauri::command]
pub fn serial_start(
    app: AppHandle,
    state: State<'_, SerialState>,
    session_id: String,
) -> Result<(), String> {
    let (plugin, charset) = {
        let mut sessions = state.sessions.lock().unwrap();
        let session = sessions
            .get_mut(&session_id)
            .ok_or("Serial session is closed")?;
        if session.reading {
            return Ok(());
        }
        session.reading = true;
        (Arc::clone(&session.plugin), session.charset)
    };

    tauri::async_runtime::spawn(async move {
        let mut decoder = charset.new_decoder_without_bom_handling();
        let output = format!("serial://output/{session_id}");
        let error = loop {
            let reply =
                tokio::time::timeout(Duration::from_secs(5), plugin.call("read", Value::Null))
                    .await;
            let value = match reply {
                Ok(Ok(value)) => value,
                Ok(Err(error)) => break error,
                Err(_) => break "Reading from the serial port timed out".into(),
            };
            if value.is_null() {
                continue;
            }
            let Some(data) = value.as_str() else {
                break "Invalid serial output".into();
            };
            let data = if is_utf8(charset) {
                data.to_owned()
            } else {
                let Ok(bytes) = STANDARD.decode(data) else {
                    break "Invalid serial output".into();
                };
                let mut text = String::with_capacity(bytes.len() * 4 + 4);
                let _ = decoder.decode_to_string(&bytes, &mut text, false);
                STANDARD.encode(text)
            };
            let _ = app.emit(&output, data);
        };
        let session = app
            .state::<SerialState>()
            .sessions
            .lock()
            .unwrap()
            .remove(&session_id);
        if session.is_some() {
            plugin.shutdown();
            let _ = app.emit(&format!("serial://exit/{session_id}"), error);
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn serial_write(
    state: State<'_, SerialState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let (plugin, charset, write_lock) = {
        let sessions = state.sessions.lock().unwrap();
        let session = sessions
            .get(&session_id)
            .ok_or("Serial session is closed")?;
        (
            Arc::clone(&session.plugin),
            session.charset,
            Arc::clone(&session.write_lock),
        )
    };
    let _write = write_lock.lock().await;
    for chunk in encode_input(charset, &data).chunks(4096) {
        tokio::time::timeout(
            Duration::from_secs(5),
            plugin.call("write", json!(STANDARD.encode(chunk))),
        )
        .await
        .map_err(|_| "Writing to the serial port timed out")??;
    }
    Ok(())
}

#[tauri::command]
pub fn serial_close(state: State<'_, SerialState>, session_id: String) {
    let session = state.sessions.lock().unwrap().remove(&session_id);
    if let Some(session) = session {
        session.plugin.shutdown();
    }
}
