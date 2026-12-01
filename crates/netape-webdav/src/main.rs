use anyhow::{anyhow, bail, ensure, Context, Result};
use percent_encoding::percent_decode_str;
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const PROPERTIES: &str = r#"<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:getlastmodified/></D:prop></D:propfind>"#;
const MAX_XML: usize = 8 * 1024 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct Config {
    endpoint: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}

struct Connection {
    base: Url,
    client: Client,
    config: Config,
}

#[derive(Deserialize)]
struct MultiStatus {
    #[serde(rename = "response", default)]
    responses: Vec<Resource>,
}

#[derive(Deserialize)]
struct Resource {
    href: String,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    propstat: Vec<PropStat>,
}

#[derive(Deserialize)]
struct PropStat {
    status: String,
    prop: Properties,
}

#[derive(Deserialize)]
struct Properties {
    resourcetype: Option<ResourceType>,
    getcontentlength: Option<String>,
    getlastmodified: Option<String>,
}

#[derive(Deserialize)]
struct ResourceType {
    collection: Option<Empty>,
}

#[derive(Deserialize)]
struct Empty {}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    is_dir: bool,
    size: u64,
    modified: u64,
}

fn valid_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.contains(['/', '\\'])
        && !segment.chars().any(char::is_control)
}

fn segments(path: &str) -> Result<Vec<&str>> {
    let path = path
        .strip_prefix('/')
        .context("WebDAV path must start with /")?;
    let path = path.strip_suffix('/').unwrap_or(path);
    if path.is_empty() {
        return Ok(vec![]);
    }
    let parts: Vec<_> = path.split('/').collect();
    ensure!(
        parts.iter().all(|part| valid_segment(part)),
        "Invalid WebDAV path"
    );
    Ok(parts)
}

fn url_segments(url: &Url) -> Option<Vec<String>> {
    let mut parts: Vec<_> = url.path_segments()?.collect();
    if parts.last() == Some(&"") {
        parts.pop();
    }
    parts
        .into_iter()
        .map(|part| {
            let value = percent_decode_str(part).decode_utf8().ok()?;
            valid_segment(&value).then(|| value.into_owned())
        })
        .collect()
}

fn status_code(status: &str) -> Option<u16> {
    status.split_ascii_whitespace().nth(1)?.parse().ok()
}

fn successful(status: &str) -> bool {
    status_code(status).is_some_and(|code| (200..300).contains(&code))
}

fn checked(response: Response, expected: &[StatusCode]) -> Result<Response> {
    let status = response.status();
    if expected.contains(&status) {
        return Ok(response);
    }
    match status {
        StatusCode::UNAUTHORIZED => bail!("WebDAV sign-in failed (HTTP 401)"),
        StatusCode::FORBIDDEN => bail!("WebDAV permission denied (HTTP 403)"),
        StatusCode::MULTI_STATUS => {
            bail!("The WebDAV server reported a partial operation (HTTP 207)")
        }
        status if status.is_redirection() => {
            bail!("WebDAV redirect refused; use the final server URL")
        }
        _ => bail!("WebDAV request failed (HTTP {})", status.as_u16()),
    }
}

impl Connection {
    fn new(config: Config) -> Result<Self> {
        let mut base =
            Url::parse(config.endpoint.trim()).map_err(|_| anyhow!("Invalid WebDAV server URL"))?;
        ensure!(
            matches!(base.scheme(), "http" | "https")
                && base.has_host()
                && base.username().is_empty()
                && base.password().is_none()
                && base.query().is_none()
                && base.fragment().is_none()
                && url_segments(&base).is_some(),
            "Enter an HTTP(S) WebDAV URL without credentials, query, or fragment"
        );
        ensure!(
            !config.username.contains(':')
                && (!config.username.is_empty() || config.password.is_empty()),
            "Enter a valid WebDAV username with the password"
        );
        base.path_segments_mut()
            .map_err(|()| anyhow!("Invalid WebDAV path"))?
            .pop_if_empty()
            .push("");
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(IO_TIMEOUT)
            .user_agent("Netape-WebDAV/1")
            .build()?;
        Ok(Self {
            base,
            client,
            config,
        })
    }

    fn request(&self, method: Method, url: Url) -> RequestBuilder {
        let request = self.client.request(method, url);
        if self.config.username.is_empty() {
            request
        } else {
            request.basic_auth(&self.config.username, Some(&self.config.password))
        }
    }

    fn url(&self, path: &str, collection: bool) -> Result<Url> {
        let parts = segments(path)?;
        let mut url = self.base.clone();
        if !parts.is_empty() {
            let mut url_path = url
                .path_segments_mut()
                .map_err(|()| anyhow!("Invalid WebDAV path"))?;
            url_path.pop_if_empty().extend(parts);
            if collection {
                url_path.push("");
            }
        }
        Ok(url)
    }

    async fn props(&self, url: &Url, list: bool) -> Result<(Entry, Vec<Entry>)> {
        let request = self
            .request(Method::from_bytes(b"PROPFIND")?, url.clone())
            .timeout(IO_TIMEOUT)
            .header("Depth", if list { "1" } else { "0" })
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(PROPERTIES);
        let mut response = checked(request.send().await?, &[StatusCode::MULTI_STATUS])?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                bytes.len() + chunk.len() <= MAX_XML,
                "WebDAV directory listing is too large"
            );
            bytes.extend_from_slice(&chunk);
        }
        parse_properties(url, &bytes, list)
    }

    async fn stat(&self, path: &str) -> Result<Entry> {
        // Collections on some servers only answer the slash form.
        let url = self.url(path, false)?;
        let result = self.props(&url, false).await;
        match result {
            Err(error)
                if !url.path().ends_with('/')
                    && !error.chain().any(|e| e.is::<reqwest::Error>()) =>
            {
                self.props(&self.url(path, true)?, false)
                    .await
                    .map(|(entry, _)| entry)
                    .or(Err(error))
            }
            other => other.map(|(entry, _)| entry),
        }
    }

    async fn mutate(
        &self,
        method: &str,
        path: &str,
        collection: bool,
        dest: Option<&str>,
    ) -> Result<()> {
        ensure!(
            !segments(path)?.is_empty(),
            "Cannot modify the WebDAV connection root"
        );
        let mut request = self
            .request(
                Method::from_bytes(method.as_bytes())?,
                self.url(path, collection)?,
            )
            .timeout(IO_TIMEOUT);
        if let Some(dest) = dest {
            ensure!(
                !segments(dest)?.is_empty(),
                "Cannot replace the WebDAV connection root"
            );
            request = request
                .header("Destination", self.url(dest, collection)?.as_str())
                .header("Overwrite", "F");
        }
        if method == "PUT" {
            request = request.header("If-None-Match", "*").body("");
        }
        checked(
            request.send().await?,
            &[StatusCode::OK, StatusCode::CREATED, StatusCode::NO_CONTENT],
        )?;
        Ok(())
    }

    async fn upload(&self, local: &Path, remote: &str, id: &str) -> Result<()> {
        ensure!(
            !segments(remote)?.is_empty(),
            "Cannot upload to the WebDAV connection root"
        );
        let file = tokio::fs::File::open(local)
            .await
            .context("Cannot open local file")?;
        let meta = file.metadata().await?;
        ensure!(meta.is_file(), "Select a local file to upload");
        let total = meta.len();
        let progress = Progress::new(id, total);
        let request = self
            .request(Method::PUT, self.url(remote, false)?)
            .header(reqwest::header::CONTENT_LENGTH, total);
        let request = if total == 0 {
            request.body("")
        } else {
            let progress = Progress::new(id, total);
            let stream = futures_util::stream::try_unfold(
                (file.take(total), progress),
                |(mut file, mut progress)| async move {
                    let mut chunk = vec![0; 64 * 1024];
                    let n = tokio::time::timeout(IO_TIMEOUT, file.read(&mut chunk)).await??;
                    if n == 0 {
                        if progress.transferred != progress.total {
                            return Err(io::Error::new(
                                io::ErrorKind::UnexpectedEof,
                                "Local file changed during upload",
                            ));
                        }
                        return Ok(None);
                    }
                    chunk.truncate(n);
                    progress.advance(n);
                    Ok::<_, io::Error>(Some((chunk, (file, progress))))
                },
            );
            request.body(reqwest::Body::wrap_stream(stream))
        };
        checked(
            request.send().await?,
            &[StatusCode::OK, StatusCode::CREATED, StatusCode::NO_CONTENT],
        )?;
        progress.emit(total);
        Ok(())
    }

    async fn download(&self, remote: &str, local: &Path, id: &str) -> Result<()> {
        ensure!(
            !segments(remote)?.is_empty(),
            "Select a WebDAV file to download"
        );
        let mut response = checked(
            self.request(Method::GET, self.url(remote, false)?)
                .send()
                .await?,
            &[StatusCode::OK],
        )?;
        let total = response.content_length();
        let mut progress = Progress::new(id, total.unwrap_or(0));
        let parent = local
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let temporary =
            tempfile::NamedTempFile::new_in(parent).context("Cannot create local download file")?;
        let (file, temporary) = temporary.into_parts();
        let mut file = tokio::fs::File::from_std(file);
        while let Some(chunk) = response.chunk().await? {
            file.write_all(&chunk).await?;
            progress.advance(chunk.len());
        }
        ensure!(
            total.is_none_or(|expected| expected == progress.transferred),
            "Incomplete WebDAV download"
        );
        file.flush().await?;
        drop(file);
        temporary
            .persist(local)
            .context("Cannot save the downloaded file")?;
        progress.emit(progress.transferred);
        Ok(())
    }
}

fn parse_properties(url: &Url, bytes: &[u8], list: bool) -> Result<(Entry, Vec<Entry>)> {
    let xml = std::str::from_utf8(bytes).context("WebDAV XML is not UTF-8")?;
    let mut reader = quick_xml::NsReader::from_str(xml);
    let mut found = false;
    loop {
        use quick_xml::events::Event;
        match reader.read_resolved_event().context("Invalid WebDAV XML")? {
            (quick_xml::name::ResolveResult::Bound(ns), Event::Start(tag) | Event::Empty(tag)) => {
                found = ns.as_ref() == b"DAV:" && tag.local_name().as_ref() == b"multistatus";
                break;
            }
            (_, Event::Decl(_) | Event::Text(_) | Event::PI(_) | Event::Comment(_)) => {}
            _ => break,
        }
    }
    ensure!(found, "Expected a DAV multistatus response");
    let response: MultiStatus =
        quick_xml::de::from_str(xml).map_err(|_| anyhow!("Invalid WebDAV properties"))?;
    let target = url_segments(url).context("Invalid WebDAV directory")?;
    let mut own = None;
    let mut children = BTreeMap::new();
    for row in response.responses {
        if row
            .status
            .as_deref()
            .is_some_and(|status| !successful(status))
        {
            continue;
        }
        let href = row.href.trim();
        let Ok(resolved) = (if href.starts_with('/') && !href.starts_with("//") {
            url.join(href)
        } else {
            Url::parse(href)
        }) else {
            continue;
        };
        if resolved.origin() != url.origin()
            || resolved.query().is_some()
            || resolved.fragment().is_some()
            || !resolved.username().is_empty()
            || resolved.password().is_some()
        {
            continue;
        }
        let Some(parts) = url_segments(&resolved) else {
            continue;
        };
        if !parts.starts_with(&target)
            || (parts.len() != target.len() && (!list || parts.len() != target.len() + 1))
        {
            continue;
        }
        let mut is_dir = None;
        let mut size = 0;
        let mut modified = 0;
        for item in row
            .propstat
            .into_iter()
            .filter(|item| successful(&item.status))
        {
            if let Some(kind) = item.prop.resourcetype {
                is_dir = Some(kind.collection.is_some());
            }
            if let Some(value) = item
                .prop
                .getcontentlength
                .and_then(|v| v.trim().parse().ok())
            {
                size = value;
            }
            if let Some(value) = item
                .prop
                .getlastmodified
                .and_then(|v| httpdate::parse_http_date(v.trim()).ok())
            {
                modified = value
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
            }
        }
        let Some(is_dir) = is_dir else { continue };
        let entry = Entry {
            name: parts.last().cloned().unwrap_or_default(),
            is_dir,
            size: if is_dir { 0 } else { size },
            modified,
        };
        if parts.len() == target.len() {
            own = Some(entry);
        } else {
            children.insert(entry.name.clone(), entry);
        }
    }
    let own =
        own.context("The WebDAV server did not return properties for the requested resource")?;
    ensure!(!list || own.is_dir, "The WebDAV path is not a directory");
    Ok((own, children.into_values().collect()))
}

struct Progress {
    id: String,
    total: u64,
    transferred: u64,
    last: Instant,
}

impl Progress {
    fn new(id: &str, total: u64) -> Self {
        Self {
            id: id.into(),
            total,
            transferred: 0,
            last: Instant::now(),
        }
    }

    fn advance(&mut self, n: usize) {
        self.transferred += n as u64;
        if self.last.elapsed() >= Duration::from_millis(100) {
            self.emit(self.transferred);
            self.last = Instant::now();
        }
    }

    fn emit(&self, transferred: u64) {
        message(
            json!({"method":"progress","params":{"transferId":self.id,"transferred":transferred,"total":self.total}}),
        );
    }
}

fn message(value: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{value}");
    let _ = out.flush();
}

fn text<'a>(params: &'a Value, key: &str) -> Result<&'a str> {
    params
        .get(key)
        .and_then(Value::as_str)
        .with_context(|| format!("Missing WebDAV parameter: {key}"))
}

async fn run(connection: &Connection, method: &str, params: Value) -> Result<Value> {
    match method {
        "list" => {
            let (_, entries) = connection
                .props(&connection.url(text(&params, "path")?, true)?, true)
                .await?;
            return Ok(json!({ "entries": entries }));
        }
        "stat" => {
            return Ok(serde_json::to_value(
                connection.stat(text(&params, "path")?).await?,
            )?)
        }
        "mkdir" => {
            connection
                .mutate("MKCOL", text(&params, "path")?, true, None)
                .await?
        }
        "create_file" => {
            connection
                .mutate("PUT", text(&params, "path")?, false, None)
                .await?
        }
        "rename" => {
            let from = text(&params, "from")?;
            let is_dir = connection.stat(from).await?.is_dir;
            connection
                .mutate("MOVE", from, is_dir, Some(text(&params, "to")?))
                .await?;
        }
        "remove" => {
            let is_dir = params
                .get("isDir")
                .and_then(Value::as_bool)
                .context("Missing WebDAV resource type")?;
            connection
                .mutate("DELETE", text(&params, "path")?, is_dir, None)
                .await?;
        }
        "upload" | "download" => {
            let remote = text(&params, "remotePath")?;
            let local = Path::new(text(&params, "localPath")?);
            let id = text(&params, "transferId")?;
            if method == "upload" {
                connection.upload(local, remote, id).await?;
            } else {
                connection.download(remote, local, id).await?;
            }
        }
        _ => bail!("Unknown WebDAV plugin command"),
    }
    Ok(Value::Null)
}

#[derive(Deserialize)]
struct Request {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

fn reply(id: u64, result: Result<Value>) {
    match result {
        Ok(result) => message(json!({"id":id,"ok":true,"result":result})),
        Err(error) => {
            let detail = error.downcast_ref::<reqwest::Error>().map(|error| {
                if error.is_timeout() {
                    "WebDAV request timed out"
                } else if error.is_connect() {
                    "Could not connect to the WebDAV server"
                } else {
                    "WebDAV request failed while sending or receiving data"
                }
            });
            message(
                json!({"id":id,"ok":false,"error":detail.map(str::to_owned).unwrap_or_else(|| error.to_string())}),
            );
        }
    }
}

#[tokio::main]
async fn main() {
    let mut input = BufReader::new(tokio::io::stdin()).lines();
    let mut connection = None::<Arc<Connection>>;
    let mut requests = tokio::task::JoinSet::new();
    loop {
        let line = tokio::select! {
            line = input.next_line() => line,
            _ = requests.join_next(), if !requests.is_empty() => continue,
        };
        let Ok(Some(line)) = line else { break };
        let Ok(Request { id, method, params }) = serde_json::from_str(&line) else {
            continue;
        };
        match method.as_str() {
            "connect" if connection.is_none() => {
                let result = async {
                    let config = serde_json::from_value(params)
                        .map_err(|_| anyhow!("Invalid WebDAV connection settings"))?;
                    let session = Connection::new(config)?;
                    ensure!(
                        session.stat("/").await?.is_dir,
                        "WebDAV URL must point to a directory"
                    );
                    connection = Some(Arc::new(session));
                    Ok(json!({"cwd":"/"}))
                }
                .await;
                reply(id, result);
            }
            "close" => {
                reply(id, Ok(Value::Null));
                break;
            }
            _ => match connection.clone() {
                Some(connection) => {
                    requests
                        .spawn(async move { reply(id, run(&connection, &method, params).await) });
                }
                None => reply(id, Err(anyhow!("WebDAV is not connected"))),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(endpoint: &str) -> Config {
        Config {
            endpoint: endpoint.into(),
            username: String::new(),
            password: String::new(),
        }
    }

    #[test]
    fn paths_stay_under_the_selected_directory() {
        let session = Connection::new(config("https://example.test/dav/root")).unwrap();
        assert_eq!(
            session.url("/文档 %20+#?&.txt", false).unwrap().as_str(),
            "https://example.test/dav/root/%E6%96%87%E6%A1%A3%20%2520+%23%3F&.txt"
        );
        for path in ["/../file", "/a//b", "/a\\b", "relative"] {
            assert!(session.url(path, false).is_err(), "{path}");
        }
        for url in [
            "ftp://example.test",
            "https://example.test?token=x",
            "https://user:pass@example.test/dav",
        ] {
            assert!(Connection::new(config(url)).is_err(), "{url}");
        }
    }

    #[test]
    fn multistatus_filters_resources_and_checks_property_status() {
        fn resource(href: &str, kind: &str, size: &str, status: u16) -> String {
            format!("<D:response><D:href>{href}</D:href><D:propstat><D:prop><D:resourcetype>{kind}</D:resourcetype><D:getcontentlength>{size}</D:getcontentlength></D:prop><D:status>HTTP/1.1 {status}</D:status></D:propstat></D:response>")
        }
        let docs = [
            resource("/dav/root/", "<D:collection/>", "", 200),
            resource("https://example.test/dav/root/a%2520.txt", "", "7", 200),
            resource("/dav/root/folder/", "<D:collection/>", "", 200),
            resource("/dav/root/private", "", "1000", 403),
            resource("/dav/root/folder/nested", "", "2", 200),
            resource("/dav/root/a%2Fb", "", "2", 200),
            resource("/dav/root-other/leak", "", "2", 200),
            resource("https://other.test/dav/root/leak", "", "2", 200),
        ];
        let xml = format!(
            "<D:multistatus xmlns:D=\"DAV:\">{}</D:multistatus>",
            docs.concat()
        );
        let url = Url::parse("https://example.test/dav/root/").unwrap();
        let (root, entries) = parse_properties(&url, xml.as_bytes(), true).unwrap();
        assert!(root.is_dir);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "a%20.txt");
        assert_eq!(entries[0].size, 7);
        assert_eq!(entries[1].name, "folder");
        assert!(entries[1].is_dir);
        assert!(parse_properties(&url, b"<multistatus/>", true).is_err());
    }
}
