//! Netape SMB sidecar. The JSON-RPC contract is shared by both backends.

use std::io::{self, BufRead, Write};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

#[cfg(any(unix, test))]
mod portable;
#[cfg(windows)]
mod windows;
#[cfg(unix)]
use portable as backend;
#[cfg(windows)]
use windows as backend;

type Out = Arc<Mutex<io::Stdout>>;

fn write_json(out: &Out, v: &Value) {
    if let Ok(s) = serde_json::to_string(v) {
        let mut o = out.lock().unwrap();
        let _ = writeln!(o, "{s}");
        let _ = o.flush();
    }
}

fn notify_progress(out: &Out, tid: &str, transferred: u64, total: u64) {
    write_json(
        out,
        &json!({
            "method": "progress",
            "params": { "transferId": tid, "transferred": transferred, "total": total }
        }),
    );
}

fn s<'a>(p: &'a Value, key: &str) -> &'a str {
    p.get(key).and_then(Value::as_str).unwrap_or("")
}

fn main() {
    let stdin = io::stdin();
    let out: Out = Arc::new(Mutex::new(io::stdout()));
    let mut session = backend::SmbSession::default();

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(req) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let id = req.get("id").and_then(Value::as_u64).unwrap_or(0);
        let method = req
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let params = req.get("params").cloned().unwrap_or(Value::Null);

        let resp = match backend::dispatch(&method, &params, &mut session, &out) {
            Ok(v) => json!({ "id": id, "ok": true, "result": v }),
            Err(e) => json!({ "id": id, "ok": false, "error": e }),
        };
        write_json(&out, &resp);

        if method == "close" {
            break;
        }
    }
}
