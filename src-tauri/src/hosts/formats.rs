use std::collections::{HashMap, HashSet};
use std::path::Path;

use netape_domain::host::{AuthenticationType, Host};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::HostBackup;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ImportFormat {
    Json,
    Csv,
    Xshell,
    Putty,
    Electerm,
    Finalshell,
    Windterm,
    Securecrt,
    Openssh,
    Mobaxterm,
}

pub(super) fn template(format: ImportFormat) -> (&'static str, &'static str) {
    match format {
        ImportFormat::Json => ("netape-hosts-template.json", "{\n  \"version\": 1,\n  \"hosts\": [],\n  \"dependencies\": []\n}\n"),
        ImportFormat::Csv => ("netape-hosts-template.csv", "Name,Host,Port,Username,Protocol,Group,Remark\r\nexample,server.example.com,22,username,SSH,Production,\r\n"),
        ImportFormat::Xshell => ("xshell-session-template.xsh", "[CONNECTION]\nSessionName=example\nHost=server.example.com\nPort=22\nProtocol=SSH\n[CONNECTION:AUTHENTICATION]\nUserName=username\n"),
        ImportFormat::Putty => ("putty-sessions-template.reg", "Windows Registry Editor Version 5.00\n\n[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\example]\n\"HostName\"=\"server.example.com\"\n\"Protocol\"=\"ssh\"\n\"PortNumber\"=dword:00000016\n\"UserName\"=\"username\"\n"),
        ImportFormat::Electerm => ("electerm-bookmarks-template.json", "{\n  \"bookmarks\": [{\n    \"id\": \"example\", \"title\": \"example\", \"host\": \"server.example.com\", \"port\": 22, \"username\": \"username\", \"type\": \"ssh\"\n  }]\n}\n"),
        ImportFormat::Finalshell => ("finalshell-connections-template.json", "{\n  \"connections\": [{\n    \"name\": \"example\", \"host\": \"server.example.com\", \"port\": 22, \"user_name\": \"username\", \"type\": 1\n  }]\n}\n"),
        ImportFormat::Windterm => ("windterm-template.sessions", "[{\n  \"session.label\": \"example\", \"session.target\": \"username@server.example.com\", \"session.port\": 22, \"session.protocol\": \"SSH\", \"session.group\": \"Production\"\n}]\n"),
        ImportFormat::Securecrt => ("securecrt-session-template.xml", "<VanDyke><key name=\"Sessions\"><key name=\"example\"><dword name=\"Is Session\">1</dword><string name=\"Hostname\">server.example.com</string><string name=\"Protocol Name\">SSH2</string><dword name=\"[SSH2] Port\">22</dword><string name=\"Username\">username</string></key></key></VanDyke>\n"),
        ImportFormat::Openssh => ("ssh-config-template", "Host example\n    HostName server.example.com\n    Port 22\n    User username\n"),
        ImportFormat::Mobaxterm => ("mobaxterm-template.mxtsessions", "[Bookmarks]\nSubRep=Production\nexample=#109#0%server.example.com%22%username%0%0#\n"),
    }
}

#[derive(Default)]
struct Session {
    name: String,
    host: String,
    port: String,
    username: String,
    protocol: String,
    group: Vec<String>,
    remark: String,
}

fn protocol(value: &str) -> Option<(&'static str, u16)> {
    match value.trim().to_ascii_lowercase().as_str() {
        "" | "ssh" | "ssh1" | "ssh2" | "sftp" => Some(("SSH", 22)),
        "telnet" => Some(("Telnet", 23)),
        "ftp" => Some(("FTP", 21)),
        "smb" => Some(("SMB", 445)),
        "s3" => Some(("S3", 0)),
        "webdav" => Some(("WebDAV", 0)),
        "local" | "shell" => Some(("Local", 0)),
        "wsl" => Some(("WSL", 0)),
        "serial" => Some(("Serial", 0)),
        _ => None,
    }
}

fn host_record(name: String, protocol: &str, parent_id: String) -> Host {
    Host {
        id: Uuid::new_v4().to_string(),
        name,
        protocol: protocol.into(),
        host: String::new(),
        port: 0,
        username: String::new(),
        remark: String::new(),
        authentication: Default::default(),
        proxy: Default::default(),
        options: netape_domain::host::Options {
            encoding: "UTF-8".into(),
            heartbeat_interval: 30,
            ..Default::default()
        },
        tunnelings: Vec::new(),
        sort: 0,
        parent_id,
        owner_id: "0".into(),
        creator_id: "0".into(),
        owner_type: String::new(),
        deleted: false,
        create_date: 0,
        update_date: 0,
    }
}

pub(super) struct ParsedHosts {
    pub backup: HostBackup,
    pub skipped: usize,
}

fn to_backup(sessions: Vec<Session>, skipped: usize) -> ParsedHosts {
    let mut skipped = skipped;
    let mut hosts = Vec::new();
    let mut folders = HashMap::new();
    for session in sessions {
        let Some((protocol, default_port)) = protocol(&session.protocol) else {
            skipped += 1;
            continue;
        };
        let address = session.host.trim();
        let name = if session.name.trim().is_empty() {
            address
        } else {
            session.name.trim()
        };
        if name.is_empty()
            || (address.is_empty() && !matches!(protocol, "Local" | "WSL" | "Serial"))
            || address.chars().any(|ch| ch.is_control())
        {
            skipped += 1;
            continue;
        }
        let port = if session.port.trim().is_empty() {
            default_port
        } else {
            match session.port.trim().parse::<u16>() {
                Ok(port) if port != 0 || default_port == 0 => port,
                _ => {
                    skipped += 1;
                    continue;
                }
            }
        };
        let mut parent = String::from("0");
        for group in session.group.into_iter().filter(|group| !group.is_empty()) {
            let key = (protocol, parent.clone(), group.clone());
            parent = folders
                .entry(key)
                .or_insert_with(|| {
                    let mut folder = host_record(group, "Folder", parent.clone());
                    folder.owner_type = protocol.into();
                    let id = folder.id.clone();
                    hosts.push(folder);
                    id
                })
                .clone();
        }
        let mut host = host_record(name.into(), protocol, parent);
        host.host = address.into();
        host.port = port;
        host.username = session.username.trim().into();
        host.remark = session.remark;
        if matches!(protocol, "SSH" | "FTP" | "SMB" | "WebDAV") {
            host.authentication.auth_type = AuthenticationType::Password;
        }
        hosts.push(host);
    }
    ParsedHosts {
        backup: HostBackup {
            version: 1,
            hosts,
            dependencies: Vec::new(),
        },
        skipped,
    }
}

fn decode(bytes: &[u8]) -> Result<String, String> {
    let (encoding, skip) = encoding_rs::Encoding::for_bom(bytes).unwrap_or((encoding_rs::UTF_8, 0));
    if let Some(value) =
        encoding.decode_without_bom_handling_and_without_replacement(&bytes[skip..])
    {
        return Ok(value.into_owned());
    }
    if skip == 0 {
        if let Some(value) =
            encoding_rs::GB18030.decode_without_bom_handling_and_without_replacement(bytes)
        {
            return Ok(value.into_owned());
        }
    }
    Err("Unsupported file encoding. Save it as UTF-8 and try again.".into())
}

pub(super) fn parse(
    format: ImportFormat,
    files: &[(String, Vec<u8>)],
) -> Result<ParsedHosts, String> {
    let mut sessions = Vec::new();
    let mut skipped = 0;
    for (path, bytes) in files {
        let filename = Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("file");
        let label = Path::new(path)
            .file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or(filename);
        let text = decode(bytes).map_err(|error| format!("{filename}: {error}"))?;
        if matches!(format, ImportFormat::Json) {
            let backup = serde_json::from_str::<HostBackup>(&text)
                .map_err(|error| format!("{filename}: {error}"))?;
            if backup.version != 1 {
                return Err("Unsupported host backup version".into());
            }
            return Ok(ParsedHosts { backup, skipped });
        }
        let parsed = match format {
            ImportFormat::Csv => parse_csv(&text),
            ImportFormat::Openssh => Ok(parse_ssh_config(&text)),
            ImportFormat::Securecrt if text.trim_start().starts_with('<') => {
                parse_securecrt_xml(&text)
            }
            ImportFormat::Xshell | ImportFormat::Securecrt | ImportFormat::Putty => {
                Ok(parse_session_file(format, &text, label))
            }
            ImportFormat::Mobaxterm => Ok(parse_moba(&text)),
            ImportFormat::Electerm | ImportFormat::Finalshell | ImportFormat::Windterm => {
                parse_json_sessions(format, &text)
            }
            ImportFormat::Json => unreachable!(),
        }
        .map_err(|error| format!("{filename}: {error}"))?;
        if parsed.is_empty() {
            skipped += 1;
        }
        sessions.extend(parsed);
    }
    Ok(to_backup(sessions, skipped))
}

const CSV_HEADER: [&str; 7] = [
    "Name", "Host", "Port", "Username", "Protocol", "Group", "Remark",
];

fn header_key(value: &str) -> String {
    value.trim().to_lowercase().replace([' ', '_', '-'], "")
}

fn parse_csv(text: &str) -> Result<Vec<Session>, String> {
    let first_line = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("");
    let delimiter = if first_line.contains(',') {
        b','
    } else if first_line.contains('\t') {
        b'\t'
    } else if first_line.contains(';') {
        b';'
    } else {
        b','
    };
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .flexible(true)
        .from_reader(text.as_bytes());
    let headers = reader.headers().map_err(|error| error.to_string())?.clone();
    let own_export = headers.iter().eq(CSV_HEADER);
    let keys: Vec<_> = headers.iter().map(header_key).collect();
    let col = |names: &[&str]| {
        names
            .iter()
            .find_map(|name| keys.iter().position(|key| key == name))
    };
    let name = col(&["name", "sessionname", "label", "名称", "会话名"]);
    let host = col(&[
        "host",
        "address",
        "hostname",
        "ip",
        "ipaddress",
        "server",
        "主机",
        "地址",
        "主机地址",
    ])
    .ok_or("CSV needs a Host or Address column")?;
    let port = col(&["port", "portnumber", "端口"]);
    let username = col(&["username", "user", "login", "用户名", "用户", "账号"]);
    let proto = col(&["protocol", "type", "协议"]);
    let group = col(&["group", "folder", "category", "分组", "分类"]);
    let remark = col(&["remark", "description", "comment", "备注", "说明"]);
    reader
        .records()
        .map(|record| {
            let record = record.map_err(|error| error.to_string())?;
            let get = |index: Option<usize>| -> String {
                let cell = index.and_then(|index| record.get(index)).unwrap_or("");
                if own_export {
                    cell.strip_prefix('\'').unwrap_or(cell).to_string()
                } else {
                    cell.to_string()
                }
            };
            let group = get(group);
            let group = if own_export {
                group
                    .split('/')
                    .filter(|part| !part.is_empty())
                    .map(|part| part.replace("%2F", "/").replace("%25", "%"))
                    .collect()
            } else {
                split_group(&group)
            };
            Ok(Session {
                name: get(name),
                host: get(Some(host)),
                port: get(port),
                username: get(username),
                protocol: get(proto),
                group,
                remark: get(remark),
            })
        })
        .collect()
}

fn spreadsheet_text(value: &str) -> String {
    // Excel and similar tools may evaluate a cell even when the CSV cell is quoted.
    if value.starts_with(['\'', '\t', '\r', '\n'])
        || value
            .trim_start()
            .starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
    {
        format!("'{value}")
    } else {
        value.into()
    }
}

pub(super) fn encode_csv(hosts: &[Host]) -> Result<(Vec<u8>, usize), String> {
    let mut writer = csv::WriterBuilder::new()
        .terminator(csv::Terminator::CRLF)
        .from_writer(vec![0xef, 0xbb, 0xbf]);
    writer
        .write_record(CSV_HEADER)
        .map_err(|error| error.to_string())?;
    let folders: HashMap<_, _> = hosts
        .iter()
        .filter(|host| host.is_folder())
        .map(|host| (host.id.as_str(), host))
        .collect();
    let mut count = 0;
    for host in hosts
        .iter()
        .filter(|host| !host.deleted && !host.is_folder() && !host.is_temporary())
    {
        let mut parents = Vec::new();
        let mut seen = HashSet::new();
        let mut parent = host.parent_id.as_str();
        while let Some(folder) = folders.get(parent).filter(|_| seen.insert(parent)) {
            parents.push(folder.name.replace('%', "%25").replace('/', "%2F"));
            parent = &folder.parent_id;
        }
        parents.reverse();
        writer
            .write_record([
                spreadsheet_text(&host.name),
                spreadsheet_text(&host.host),
                host.port.to_string(),
                spreadsheet_text(&host.username),
                host.protocol.clone(),
                spreadsheet_text(&parents.join("/")),
                spreadsheet_text(&host.remark),
            ])
            .map_err(|error| error.to_string())?;
        count += 1;
    }
    writer
        .into_inner()
        .map(|data| (data, count))
        .map_err(|error| error.to_string())
}

fn split_group(group: &str) -> Vec<String> {
    group
        .split(['/', '\\'])
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_string)
        .collect()
}

fn parse_ssh_config(text: &str) -> Vec<Session> {
    // Import explicit aliases and connection fields only. Never resolve Include,
    // execute Match/ProxyCommand, or read files named by IdentityFile.
    let mut sessions = Vec::new();
    let mut aliases = Vec::new();
    let mut host = None;
    let mut username = None;
    let mut port = None;
    let finish = |sessions: &mut Vec<Session>,
                  aliases: &mut Vec<String>,
                  host: &mut Option<String>,
                  username: &mut Option<String>,
                  port: &mut Option<String>| {
        for alias in aliases.drain(..) {
            sessions.push(Session {
                host: host
                    .as_ref()
                    .map_or_else(|| alias.clone(), |value| value.replace("%h", &alias)),
                name: alias,
                username: username.clone().unwrap_or_default(),
                port: port.clone().unwrap_or_default(),
                ..Default::default()
            });
        }
        *host = None;
        *username = None;
        *port = None;
    };
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or("").trim();
        let Some((key, value)) = line.split_once(|ch: char| ch.is_whitespace() || ch == '=') else {
            continue;
        };
        let value = value
            .trim()
            .trim_start_matches('=')
            .trim()
            .trim_matches('"');
        if value.is_empty() {
            continue;
        }
        match key.to_ascii_lowercase().as_str() {
            "host" | "match" => {
                finish(
                    &mut sessions,
                    &mut aliases,
                    &mut host,
                    &mut username,
                    &mut port,
                );
                if key.eq_ignore_ascii_case("host") {
                    aliases = value
                        .split_whitespace()
                        .map(|alias| alias.trim_matches('"'))
                        .filter(|alias| {
                            !alias.is_empty()
                                && !alias.starts_with('!')
                                && !alias.contains(['*', '?'])
                        })
                        .map(str::to_string)
                        .collect();
                }
            }
            "hostname" => {
                host.get_or_insert_with(|| value.into());
            }
            "user" => {
                username.get_or_insert_with(|| value.into());
            }
            "port" => {
                port.get_or_insert_with(|| value.into());
            }
            _ => {}
        }
    }
    finish(
        &mut sessions,
        &mut aliases,
        &mut host,
        &mut username,
        &mut port,
    );
    sessions
}

fn percent_decode(text: &str) -> String {
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let Some((&first, tail)) = rest.split_first() {
        if first == b'%' && tail.len() >= 2 {
            if let Some(value) = std::str::from_utf8(&tail[..2])
                .ok()
                .and_then(|s| u8::from_str_radix(s, 16).ok())
            {
                bytes.push(value);
                rest = &tail[2..];
                continue;
            }
        }
        bytes.push(first);
        rest = tail;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn parse_session_file(format: ImportFormat, text: &str, label: &str) -> Vec<Session> {
    let mut sessions = Vec::new();
    let mut name = if matches!(format, ImportFormat::Putty) {
        String::new()
    } else {
        label.to_string()
    };
    let mut values = HashMap::<String, String>::new();
    let mut section = String::new();
    let flush = |name: &str, values: &mut HashMap<String, String>, sessions: &mut Vec<Session>| {
        if name.is_empty() || values.is_empty() {
            values.clear();
            return;
        }
        let get = |keys: &[&str]| {
            keys.iter()
                .find_map(|key| values.get(*key))
                .cloned()
                .unwrap_or_default()
        };
        let protocol = get(&["protocol", "protocolname"]);
        let port = match protocol.to_ascii_lowercase().as_str() {
            "telnet" => get(&["[telnet]port", "port", "portnumber"]),
            "ssh1" => get(&["[ssh1]port", "port", "portnumber"]),
            _ => get(&["[ssh2]port", "port", "portnumber"]),
        };
        let name_override = get(&["sessionname"]);
        sessions.push(Session {
            name: if name_override.is_empty() {
                name.into()
            } else {
                name_override
            },
            host: get(&["hostname", "host"]),
            username: get(&["username", "user"]),
            protocol,
            port,
            remark: get(&["description", "comment"]),
            ..Default::default()
        });
        values.clear();
    };
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            if matches!(format, ImportFormat::Putty) {
                flush(&name, &mut values, &mut sessions);
                let mut parts = line[1..line.len() - 1].rsplitn(3, '\\');
                let entry = parts.next().unwrap_or("");
                name = if parts
                    .next()
                    .is_some_and(|part| part.eq_ignore_ascii_case("Sessions"))
                    && parts
                        .next()
                        .is_some_and(|prefix| prefix.to_ascii_lowercase().ends_with("\\putty"))
                    && !entry.eq_ignore_ascii_case("Default%20Settings")
                {
                    percent_decode(entry)
                } else {
                    String::new()
                };
            }
            section = line[1..line.len() - 1].to_ascii_lowercase();
            continue;
        }
        let Some((key, raw)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let raw = raw.trim();
        let (key, numeric) = if let Some(key) = key.strip_prefix("D:") {
            (key, true)
        } else {
            (key.strip_prefix("S:").unwrap_or(key), false)
        };
        let key = header_key(key.trim_matches('"'));
        if matches!(format, ImportFormat::Xshell) {
            let connection = matches!(section.as_str(), "" | "connection");
            let auth = section.starts_with("connection:authentication");
            if !connection && !(auth && matches!(key.as_str(), "username" | "user")) {
                continue;
            }
        }
        if !matches!(
            key.as_str(),
            "sessionname"
                | "hostname"
                | "host"
                | "username"
                | "user"
                | "protocol"
                | "protocolname"
                | "[ssh2]port"
                | "[ssh1]port"
                | "[telnet]port"
                | "port"
                | "portnumber"
                | "description"
                | "comment"
        ) {
            continue;
        }
        let hex = raw
            .strip_prefix("dword:")
            .or_else(|| numeric.then_some(raw));
        let value = if let Some(hex) = hex {
            u32::from_str_radix(hex, 16)
                .map(|value| value.to_string())
                .unwrap_or_else(|_| raw.into())
        } else {
            raw.trim_matches('"').to_string()
        };
        values.insert(key, value);
    }
    flush(&name, &mut values, &mut sessions);
    sessions
}

fn parse_securecrt_xml(text: &str) -> Result<Vec<Session>, String> {
    let document = roxmltree::Document::parse(text).map_err(|error| error.to_string())?;
    let root = document
        .descendants()
        .find(|node| node.has_tag_name("key") && node.attribute("name") == Some("Sessions"))
        .ok_or("SecureCRT XML export does not contain Sessions")?;
    let mut sessions = Vec::new();
    for node in root
        .descendants()
        .filter(|node| node.has_tag_name("key") && *node != root)
    {
        let get = |name| {
            node.children()
                .find(|child| {
                    child.is_element()
                        && !child.has_tag_name("key")
                        && child.attribute("name") == Some(name)
                })
                .and_then(|child| child.text())
                .unwrap_or_default()
                .trim()
        };
        if get("Is Session") != "1" && get("Hostname").is_empty() {
            continue;
        }
        let protocol = get("Protocol Name");
        let port_field = match protocol.to_ascii_lowercase().as_str() {
            "telnet" => "[Telnet] Port",
            "ssh1" => "[SSH1] Port",
            _ => "[SSH2] Port",
        };
        let mut group: Vec<_> = node
            .ancestors()
            .skip(1)
            .take_while(|ancestor| *ancestor != root)
            .filter_map(|ancestor| ancestor.attribute("name").map(str::to_string))
            .collect();
        group.reverse();
        sessions.push(Session {
            name: node.attribute("name").unwrap_or_default().into(),
            host: get("Hostname").into(),
            username: get("Username").into(),
            port: get(port_field).into(),
            protocol: protocol.into(),
            group,
            ..Default::default()
        });
    }
    Ok(sessions)
}

fn parse_moba(text: &str) -> Vec<Session> {
    let mut group = Vec::new();
    let mut sessions = Vec::new();
    let mut bookmarks = true; // Single .moba files do not have a section header.
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            bookmarks = line
                .get(1..10)
                .is_some_and(|header| header.eq_ignore_ascii_case("Bookmarks"));
            group.clear();
            continue;
        }
        if !bookmarks {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else {
            continue;
        };
        if name.eq_ignore_ascii_case("SubRep") {
            group = split_group(value);
            continue;
        }
        let Some(settings) = value.split('#').nth(2) else {
            continue;
        };
        let mut fields = settings.split('%');
        let protocol = match fields.next() {
            Some("0") => "SSH",
            Some("1") => "Telnet",
            _ => "unsupported",
        };
        let host = fields.next().unwrap_or_default().into();
        let port = fields.next().unwrap_or_default().into();
        let username = if protocol == "SSH" {
            fields
                .next()
                .filter(|user| *user != "<default>")
                .unwrap_or_default()
                .into()
        } else {
            String::new()
        };
        sessions.push(Session {
            name: name.into(),
            host,
            port,
            username,
            protocol: protocol.into(),
            group: group.clone(),
            ..Default::default()
        });
    }
    sessions
}

fn json_field(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| match value.get(*key)? {
            Value::String(value) => Some(value.clone()),
            Value::Number(value) => Some(value.to_string()),
            _ => None,
        })
        .unwrap_or_default()
}

fn json_records<'a>(value: &'a Value, keys: &[&str]) -> Vec<&'a Value> {
    if let Some(items) = value.as_array() {
        return items.iter().collect();
    }
    for key in keys {
        if let Some(items) = value.get(*key).and_then(Value::as_array) {
            return items.iter().collect();
        }
    }
    value.is_object().then_some(value).into_iter().collect()
}

fn electerm_groups(value: &Value) -> HashMap<String, Vec<String>> {
    let Some(groups) = value.get("bookmarkGroups").and_then(Value::as_array) else {
        return HashMap::new();
    };
    let mut parents = HashMap::new();
    let mut by_id = HashMap::new();
    for group in groups {
        let id = json_field(group, &["id"]);
        if id.is_empty() {
            continue;
        }
        by_id.insert(id.clone(), group);
        for child in group
            .get("bookmarkGroupIds")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            parents.insert(child, id.clone());
        }
    }
    let mut bookmarks = HashMap::new();
    for (id, group) in &by_id {
        let mut path = Vec::new();
        let mut seen = HashSet::new();
        let mut part = id.as_str();
        while let Some(group) = by_id.get(part).filter(|_| seen.insert(part)) {
            if part != "default" {
                path.push(json_field(group, &["title", "name"]));
            }
            part = parents.get(part).map_or("", String::as_str);
        }
        path.reverse();
        for bookmark in group
            .get("bookmarkIds")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            bookmarks
                .entry(bookmark.into())
                .or_insert_with(|| path.clone());
        }
    }
    bookmarks
}

fn parse_json_sessions(format: ImportFormat, text: &str) -> Result<Vec<Session>, String> {
    let value: Value = serde_json::from_str(text).map_err(|error| error.to_string())?;
    let mut sessions = Vec::new();
    match format {
        ImportFormat::Electerm => {
            let groups = electerm_groups(&value);
            for item in json_records(&value, &["bookmarks"]) {
                sessions.push(Session {
                    name: json_field(item, &["title", "name"]),
                    host: json_field(item, &["host"]),
                    port: json_field(item, &["port"]),
                    username: json_field(item, &["username"]),
                    protocol: json_field(item, &["type", "protocol"]),
                    group: groups
                        .get(&json_field(item, &["id", "_id"]))
                        .cloned()
                        .unwrap_or_default(),
                    remark: json_field(item, &["description"]),
                });
            }
        }
        ImportFormat::Finalshell => {
            for item in json_records(&value, &["connections", "sessions"]) {
                let kind = json_field(item, &["protocol", "type"]);
                sessions.push(Session {
                    name: json_field(item, &["name", "title"]),
                    host: json_field(item, &["host", "hostname"]),
                    port: json_field(item, &["port"]),
                    username: json_field(item, &["user_name", "userName", "username", "user"]),
                    protocol: match kind.as_str() {
                        "1" => "SSH".into(),
                        _ => kind,
                    },
                    remark: json_field(item, &["description", "remark"]),
                    ..Default::default()
                });
            }
        }
        ImportFormat::Windterm => {
            for item in json_records(&value, &["sessions"]) {
                let target = json_field(item, &["session.target"]);
                let (user, address) = target.rsplit_once('@').unwrap_or(("", &target));
                sessions.push(Session {
                    name: json_field(item, &["session.label"]),
                    host: address.into(),
                    port: json_field(item, &["session.port"]),
                    username: user.into(),
                    protocol: json_field(item, &["session.protocol"]),
                    group: split_group(&json_field(item, &["session.group"])),
                    ..Default::default()
                });
            }
        }
        _ => unreachable!(),
    }
    Ok(sessions)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(format: ImportFormat, name: &str, text: &str) -> ParsedHosts {
        parse(format, &[(name.into(), text.as_bytes().into())]).unwrap()
    }

    #[test]
    fn every_downloadable_template_is_accepted_by_its_importer() {
        let formats = [
            ImportFormat::Json,
            ImportFormat::Csv,
            ImportFormat::Xshell,
            ImportFormat::Putty,
            ImportFormat::Electerm,
            ImportFormat::Finalshell,
            ImportFormat::Windterm,
            ImportFormat::Securecrt,
            ImportFormat::Openssh,
            ImportFormat::Mobaxterm,
        ];
        for format in formats {
            let (filename, content) = template(format);
            let parsed = read(format, filename, content);
            assert_eq!(parsed.skipped, 0, "{filename}");
            if !matches!(format, ImportFormat::Json) {
                assert!(
                    parsed.backup.hosts.iter().any(|host| !host.is_folder()),
                    "{filename}"
                );
            }
        }
    }

    #[test]
    fn session_formats_use_the_connection_fields() {
        let inputs = [
            (ImportFormat::Csv, "example.csv", "\u{feff}名称,地址,端口,用户名\r\n测试,test.example,2222,alice"),
            (ImportFormat::Xshell, "example.xsh", "[CONNECTION]\nHost=test.example\nPort=2222\nProtocol=SSH\n[CONNECTION:AUTHENTICATION]\nUserName=alice\n[CONNECTION:PROXY]\nHost=proxy.example\nPort=1080\nUserName=proxy"),
            (ImportFormat::Putty, "example.reg", r#"Windows Registry Editor Version 5.00
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Testing%20PuTTY]
"HostName"="test.example"
"Protocol"="ssh"
"PortNumber"=dword:000008ae
"UserName"="alice""#),
            (ImportFormat::Electerm, "example.json", r#"{"bookmarks":[{"id":"test","title":"example","host":"test.example","port":2222,"username":"alice","type":"ssh"}],"bookmarkGroups":[{"id":"group","title":"Team","bookmarkIds":["test"]}]}"#),
            (ImportFormat::Finalshell, "example_connect_config.json", r#"{"name":"example","host":"test.example","port":2222,"user_name":"alice","type":1}"#),
            (ImportFormat::Windterm, "user.sessions", r#"[{"session.label":"example","session.target":"alice@test.example","session.port":2222,"session.protocol":"SSH","session.group":"Team"}]"#),
            (ImportFormat::Securecrt, "example.ini", r#"S:"Hostname"=test.example
S:"Protocol Name"=SSH2
D:"[SSH2] Port"=000008ae
D:"[Telnet] Port"=00000017
S:"Username"=alice"#),
            (ImportFormat::Securecrt, "example.xml", r#"<VanDyke><key name="Sessions"><key name="Team"><key name="Server"><dword name="Is Session">1</dword><string name="Hostname">test.example</string><string name="Protocol Name">SSH2</string><dword name="[SSH2] Port">2222</dword><string name="Username">alice</string></key></key></key></VanDyke>"#),
            (ImportFormat::Openssh, "config", "Include other\nHost *\n    ProxyCommand ignored\nHost example\n    HostName test.example\n    Port 2222\n    User alice"),
            (ImportFormat::Mobaxterm, "example.mxtsessions", "[Bookmarks]\nSubRep=Team\nexample=#109#0%test.example%2222%alice%0%0#"),
        ];
        for (format, filename, data) in inputs {
            let result = read(format, filename, data);
            assert_eq!(result.skipped, 0, "{filename}");
            let hosts: Vec<_> = result
                .backup
                .hosts
                .iter()
                .filter(|host| !host.is_folder())
                .collect();
            assert_eq!(hosts.len(), 1, "{filename}");
            let host = hosts[0];
            assert_eq!(host.host, "test.example", "{filename}");
            assert_eq!(host.port, 2222, "{filename}");
            assert_eq!(host.username, "alice", "{filename}");
            assert_eq!(host.protocol, "SSH", "{filename}");
            assert!(host.authentication.password.is_empty(), "{filename}");
        }
    }

    #[test]
    fn csv_preserves_unicode_quotes_line_breaks_and_group_names() {
        let folder = host_record("研发/%2F".into(), "Folder", "0".into());
        let mut host = host_record("=测试,\"SSH\"".into(), "SSH", folder.id.clone());
        host.host = "test.example".into();
        host.port = 22;
        host.username = "'alice".into();
        host.remark = "第一行\n第二行".into();
        host.authentication.password = "never exported".into();
        let (data, count) = encode_csv(&[folder, host.clone()]).unwrap();
        assert_eq!(count, 1);
        assert!(data.starts_with(&[0xef, 0xbb, 0xbf]));
        let csv = std::str::from_utf8(&data).unwrap();
        assert!(csv.contains("'=测试"));
        assert!(!csv.contains("never exported"));
        let backup = read(ImportFormat::Csv, "export.csv", csv).backup;
        assert_eq!(backup.hosts[0].name, "研发/%2F");
        assert_eq!(backup.hosts[1].parent_id, backup.hosts[0].id);
        assert_eq!(backup.hosts[1].name, host.name);
        assert_eq!(backup.hosts[1].username, host.username);
        assert_eq!(backup.hosts[1].remark, host.remark);
    }
}
