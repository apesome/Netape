use anyhow::{anyhow, bail, Context, Result};
use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use reqwest::{Body, Client, Response, StatusCode};
use rusty_s3::actions::{
    AbortMultipartUpload, CompleteMultipartUpload, CreateMultipartUpload, ListObjectsV2, UploadPart,
};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use url::{Host, Url};

const SIGNED_FOR: Duration = Duration::from_secs(900);
const PART_SIZE: usize = 16 * 1024 * 1024;
const MAX_XML_RESPONSE: usize = 8 * 1024 * 1024;
const COPY_ENCODING: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'/')
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

struct Connection {
    bucket: Bucket,
    credentials: Credentials,
    http: Client,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    #[serde(default)]
    endpoint: String,
    bucket: String,
    #[serde(default)]
    region: String,
    #[serde(default)]
    addressing: String,
    access_key_id: String,
    secret_access_key: String,
    #[serde(default)]
    session_token: String,
    #[serde(default)]
    default_dir: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct ListPage {
    #[serde(default)]
    contents: Vec<Object>,
    #[serde(default)]
    common_prefixes: Vec<Prefix>,
    #[serde(default)]
    is_truncated: bool,
    next_continuation_token: Option<String>,
    encoding_type: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Object {
    key: String,
    size: u64,
    last_modified: Option<String>,
}

#[derive(Deserialize)]
struct Prefix {
    #[serde(rename = "Prefix")]
    prefix: String,
}

#[derive(Deserialize)]
struct Copied {
    #[serde(rename = "ETag")]
    etag: String,
}

#[derive(Deserialize)]
struct UploadStarted {
    #[serde(rename = "UploadId")]
    upload_id: String,
}

#[derive(Deserialize)]
struct ServiceError {
    #[serde(rename = "Code")]
    code: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    is_dir: bool,
    size: u64,
    modified: u64,
}

impl Connection {
    fn new(config: &Config) -> Result<Self> {
        let region = match config.region.trim() {
            "" => "us-east-1",
            region
                if region.bytes().all(|byte| {
                    byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'
                }) =>
            {
                region
            }
            _ => bail!("Invalid S3 region"),
        };
        let aws = config.endpoint.trim().is_empty();
        let endpoint = if aws {
            let suffix = if region.starts_with("cn-") {
                "amazonaws.com.cn"
            } else {
                "amazonaws.com"
            };
            Url::parse(&format!("https://s3.{region}.{suffix}"))
        } else {
            Url::parse(config.endpoint.trim())
        }
        .map_err(|_| anyhow!("Invalid S3 endpoint. Enter the full HTTP or HTTPS URL."))?;
        if !matches!(endpoint.scheme(), "http" | "https")
            || endpoint.host().is_none()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            bail!(
                "S3 endpoint must be an HTTP or HTTPS URL without credentials, query or fragment"
            );
        }
        let name = config.bucket.trim();
        if name.is_empty()
            || name.split('.').any(|label| {
                !label.starts_with(|c: char| c.is_ascii_alphanumeric())
                    || !label.ends_with(|c: char| c.is_ascii_alphanumeric())
                    || !label.bytes().all(|byte| {
                        byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'
                    })
            })
        {
            bail!("Invalid bucket name");
        }
        let style = match config.addressing.as_str() {
            "" | "auto" if aws && !name.contains('.') => UrlStyle::VirtualHost,
            "" | "auto" | "path" => UrlStyle::Path,
            "virtual" => UrlStyle::VirtualHost,
            _ => bail!("Invalid S3 addressing style"),
        };
        if matches!(style, UrlStyle::VirtualHost)
            && !matches!(endpoint.host(), Some(Host::Domain(_)))
        {
            bail!("Virtual-host addressing requires a DNS endpoint. Use path-style addressing for IP addresses.");
        }
        let bucket = Bucket::new(endpoint, style, name.to_owned(), region.to_owned())?;
        let key = config.access_key_id.trim();
        let secret = &config.secret_access_key;
        if key.is_empty() || secret.is_empty() {
            bail!("S3 access key ID and secret access key are required");
        }
        let credentials = if config.session_token.trim().is_empty() {
            Credentials::new(key, secret)
        } else {
            Credentials::new_with_token(key, secret, config.session_token.trim())
        };
        let http = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(60))
            .build()?;
        Ok(Self {
            bucket,
            credentials,
            http,
        })
    }

    fn listing<'a>(&'a self, prefix: &'a str, max_keys: usize) -> ListObjectsV2<'a> {
        let mut action = ListObjectsV2::new(&self.bucket, Some(&self.credentials));
        action.query_mut().insert("encoding-type", "url");
        action.query_mut().insert("max-keys", max_keys.to_string());
        if !prefix.is_empty() {
            action.query_mut().insert("prefix", prefix);
        }
        action
    }

    async fn page(&self, action: &ListObjectsV2<'_>) -> Result<ListPage> {
        let response = checked(self.http.get(action.sign(SIGNED_FOR)).send().await?).await?;
        if header(&response, "content-type")
            .and_then(|value| value.split(';').next())
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("text/html"))
        {
            bail!("The endpoint returned a web page. For MinIO, enter the S3 API URL (commonly port 9000) instead of the web console URL.");
        }
        parse_document(&xml_body(response).await?, "ListBucketResult")
    }

    async fn list(&self, prefix: &str) -> Result<Vec<Entry>> {
        let mut action = self.listing(prefix, 1000);
        action.query_mut().insert("delimiter", "/");
        let mut entries = Vec::new();
        let mut tokens = HashSet::new();
        loop {
            let page = self.page(&action).await?;
            let encoded = page.encoding_type.as_deref() == Some("url");
            for object in page.contents {
                let key = decode_key(&object.key, encoded)?;
                if let Some(name) = child(prefix, &key, false) {
                    let modified = object
                        .last_modified
                        .and_then(|time| time.parse::<jiff::Timestamp>().ok())
                        .and_then(|time| time.as_second().try_into().ok())
                        .unwrap_or(0);
                    entries.push(Entry {
                        name: name.into(),
                        is_dir: false,
                        size: object.size,
                        modified,
                    });
                }
            }
            for folder in page.common_prefixes {
                let key = decode_key(&folder.prefix, encoded)?;
                if let Some(name) = child(prefix, &key, true) {
                    entries.push(Entry {
                        name: name.into(),
                        is_dir: true,
                        size: 0,
                        modified: 0,
                    });
                }
            }
            if !page.is_truncated {
                return Ok(entries);
            }
            let token = page
                .next_continuation_token
                .filter(|token| !token.is_empty())
                .ok_or_else(|| anyhow!("S3 listing did not return a continuation token"))?;
            if !tokens.insert(token.clone()) {
                bail!("S3 listing repeated its continuation token");
            }
            action.query_mut().insert("continuation-token", token);
        }
    }

    async fn head(&self, key: &str) -> Result<Response> {
        let action = self.bucket.head_object(Some(&self.credentials), key);
        Ok(self.http.head(action.sign(SIGNED_FOR)).send().await?)
    }

    async fn stat(&self, path: &str) -> Result<Entry> {
        let name = path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or("")
            .to_owned();
        if path == "/" || path.ends_with('/') {
            let prefix = dir_prefix(path)?;
            if !prefix.is_empty() {
                let page = self.page(&self.listing(&prefix, 1)).await?;
                if page.contents.is_empty() {
                    bail!("S3 folder does not exist");
                }
            }
            return Ok(Entry {
                name,
                is_dir: true,
                size: 0,
                modified: 0,
            });
        }
        let response = checked(self.head(object_key(path)?).await?).await?;
        let size = header(&response, "content-length")
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let modified = header(&response, "last-modified")
            .and_then(|value| httpdate::parse_http_date(value).ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |time| time.as_secs());
        Ok(Entry {
            name,
            is_dir: false,
            size,
            modified,
        })
    }

    async fn put_empty(&self, key: &str) -> Result<()> {
        let action = self.bucket.put_object(Some(&self.credentials), key);
        let response = self
            .http
            .put(action.sign(SIGNED_FOR))
            .header("content-length", 0)
            .header("if-none-match", "*")
            .send()
            .await?;
        if response.status() != StatusCode::PRECONDITION_FAILED || !key.ends_with('/') {
            checked(response).await?;
        }
        Ok(())
    }

    async fn delete(&self, key: &str, etag: Option<&str>) -> Result<()> {
        let action = self.bucket.delete_object(Some(&self.credentials), key);
        let mut request = self.http.delete(action.sign(SIGNED_FOR));
        if let Some(etag) = etag {
            request = request.header("if-match", etag);
        }
        checked(request.send().await?).await?;
        Ok(())
    }

    async fn remove(&self, path: &str, is_dir: bool) -> Result<()> {
        if !is_dir {
            return self.delete(object_key(path)?, None).await;
        }
        let prefix = dir_prefix(path)?;
        if prefix.is_empty() {
            bail!("Cannot remove the bucket root");
        }
        let page = self.page(&self.listing(&prefix, 2)).await?;
        let encoded = page.encoding_type.as_deref() == Some("url");
        if page.is_truncated
            || page
                .contents
                .iter()
                .any(|object| decode_key(&object.key, encoded).map_or(true, |key| key != prefix))
        {
            bail!("The S3 folder is not empty");
        }
        self.delete(&prefix, None).await
    }

    async fn rename(&self, from: &str, to: &str) -> Result<()> {
        let from = object_key(from)?;
        let to = object_key(to)?;
        if from == to {
            return Ok(());
        }
        let destination = self.head(to).await?;
        if destination.status().is_success() {
            bail!("The destination object already exists");
        }
        if destination.status() != StatusCode::NOT_FOUND {
            checked(destination).await?;
        }
        let original = checked(self.head(from).await?).await?;
        let etag = header(&original, "etag")
            .ok_or_else(|| anyhow!("S3 did not return the source ETag"))?;
        let source = format!("/{}/{}", self.bucket.name(), from);
        let source = utf8_percent_encode(&source, COPY_ENCODING).to_string();
        let mut action = self.bucket.put_object(Some(&self.credentials), to);
        action
            .headers_mut()
            .insert("x-amz-copy-source", source.as_str());
        action
            .headers_mut()
            .insert("x-amz-copy-source-if-match", etag);
        let copied = checked(
            self.http
                .put(action.sign(SIGNED_FOR))
                .header("content-length", 0)
                .header("if-none-match", "*")
                .header("x-amz-copy-source", &source)
                .header("x-amz-copy-source-if-match", etag)
                .send()
                .await?,
        )
        .await?;
        let copied: Copied = parse_document(&xml_body(copied).await?, "CopyObjectResult")?;
        if copied.etag.is_empty() {
            bail!("S3 did not confirm the copy. The source was preserved.");
        }
        self.delete(from, Some(etag))
            .await
            .context("Object copied, but the source could not be deleted")
    }

    async fn download(&self, key: &str, path: &Path, id: &str) -> Result<()> {
        #[cfg(windows)]
        validate_local_filename(path)?;
        let action = self.bucket.get_object(Some(&self.credentials), key);
        let mut response = checked(self.http.get(action.sign(SIGNED_FOR)).send().await?).await?;
        let total = response.content_length();
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let temporary = tempfile::Builder::new()
            .prefix(".netape-s3-")
            .tempfile_in(parent)?;
        let (file, temporary_path) = temporary.into_parts();
        let mut file = tokio::fs::File::from_std(file);
        let mut progress = Progress::new(id, total.unwrap_or(0));
        while let Some(chunk) = response.chunk().await? {
            file.write_all(&chunk).await?;
            progress.advance(chunk.len() as u64);
        }
        if total.is_some_and(|total| total != progress.transferred) {
            bail!("S3 download ended before the expected file size");
        }
        file.flush().await?;
        drop(file);
        temporary_path.persist(path)?;
        progress.emit();
        Ok(())
    }

    async fn upload(&self, path: &Path, key: &str, id: &str) -> Result<()> {
        let mut file = tokio::fs::File::open(path).await?;
        let metadata = file.metadata().await?;
        if !metadata.is_file() {
            bail!("Choose a local file to upload");
        }
        let size = metadata.len();
        let mut progress = Progress::new(id, size);
        if size <= PART_SIZE as u64 {
            let mut bytes = vec![0; size as usize];
            file.read_exact(&mut bytes).await?;
            let action = self.bucket.put_object(Some(&self.credentials), key);
            checked(
                self.http
                    .put(action.sign(SIGNED_FOR))
                    .body(Body::from(bytes))
                    .send()
                    .await?,
            )
            .await?;
            progress.advance(size);
        } else {
            self.multipart(&mut file, key, size, &mut progress).await?;
        }
        progress.emit();
        Ok(())
    }

    async fn multipart(
        &self,
        file: &mut tokio::fs::File,
        key: &str,
        size: u64,
        progress: &mut Progress<'_>,
    ) -> Result<()> {
        let credentials = Some(&self.credentials);
        if size.div_ceil(PART_SIZE as u64) > 10_000 {
            bail!("S3 multipart uploads in Netape are limited to 10,000 parts of 16 MiB");
        }
        let start = CreateMultipartUpload::new(&self.bucket, credentials, key);
        let response = checked(self.http.post(start.sign(SIGNED_FOR)).send().await?).await?;
        let UploadStarted { upload_id } =
            parse_document(&xml_body(response).await?, "InitiateMultipartUploadResult")?;
        if upload_id.is_empty() {
            bail!("S3 did not return a multipart upload ID");
        }
        let result = async {
            let mut etags = Vec::new();
            let mut remaining = size;
            while remaining > 0 {
                let bytes = remaining.min(PART_SIZE as u64);
                let mut buffer = vec![0; bytes as usize];
                file.read_exact(&mut buffer).await?;
                let part = UploadPart::new(
                    &self.bucket,
                    credentials,
                    key,
                    etags.len() as u16 + 1,
                    &upload_id,
                );
                let response = checked(
                    self.http
                        .put(part.sign(SIGNED_FOR))
                        .body(buffer)
                        .send()
                        .await?,
                )
                .await?;
                let etag = header(&response, "etag")
                    .ok_or_else(|| anyhow!("S3 did not return the part ETag"))?;
                etags.push(etag.to_owned());
                remaining -= bytes;
                progress.advance(bytes);
            }
            let complete = CompleteMultipartUpload::new(
                &self.bucket,
                credentials,
                key,
                &upload_id,
                etags.iter().map(String::as_str),
            );
            let url = complete.sign(SIGNED_FOR);
            let response = checked(
                self.http
                    .post(url)
                    .header("content-type", "application/xml")
                    .body(complete.body())
                    .send()
                    .await?,
            )
            .await?;
            let completed: Copied =
                parse_document(&xml_body(response).await?, "CompleteMultipartUploadResult")?;
            if completed.etag.is_empty() {
                bail!("S3 did not confirm the completed upload");
            }
            Ok(())
        }
        .await;
        if result.is_err() {
            let abort = AbortMultipartUpload::new(&self.bucket, credentials, key, &upload_id);
            let _ = self.http.delete(abort.sign(SIGNED_FOR)).send().await;
        }
        result
    }
}

fn header<'a>(response: &'a Response, name: &str) -> Option<&'a str> {
    response.headers().get(name)?.to_str().ok()
}

async fn xml_body(mut response: Response) -> Result<String> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if chunk.len() > MAX_XML_RESPONSE - body.len() {
            bail!("S3 XML response is too large");
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).context("Invalid UTF-8 in S3 response")
}

fn parse_document<T: serde::de::DeserializeOwned>(xml: &str, expected: &str) -> Result<T> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event()? {
            Event::Start(tag) | Event::Empty(tag)
                if tag.local_name().as_ref() == expected.as_bytes() =>
            {
                return quick_xml::de::from_str(xml)
                    .with_context(|| format!("Invalid S3 {expected} response"));
            }
            Event::Start(tag) | Event::Empty(tag) if tag.local_name().as_ref() == b"Error" => {
                let code = quick_xml::de::from_str::<ServiceError>(xml)
                    .ok()
                    .and_then(|error| safe_error_code(error.code))
                    .unwrap_or_else(|| "UnknownError".into());
                bail!("S3 returned {code}");
            }
            Event::Decl(_) | Event::Comment(_) | Event::Text(_) => continue,
            _ => bail!("Unexpected S3 response. Verify that the endpoint is the S3 API."),
        }
    }
}

fn safe_error_code(code: String) -> Option<String> {
    (code.len() <= 64 && !code.is_empty() && code.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .then_some(code)
}

async fn checked(mut response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let region = header(&response, "x-amz-bucket-region")
        .filter(|region| {
            region.len() <= 64
                && region
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
        .map(str::to_owned);
    let mut body = Vec::new();
    while body.len() < 8192 {
        match response.chunk().await {
            Ok(Some(chunk)) => body.extend_from_slice(&chunk[..chunk.len().min(8192 - body.len())]),
            _ => break,
        }
    }
    let code = quick_xml::de::from_reader::<_, ServiceError>(body.as_slice())
        .ok()
        .and_then(|error| safe_error_code(error.code))
        .map_or_else(String::new, |code| format!(" ({code})"));
    let region = region.map_or_else(String::new, |region| format!(". Bucket region: {region}"));
    bail!("S3 returned HTTP {status}{code}{region}");
}

fn valid_segment(segment: &str) -> bool {
    !matches!(segment, "" | "." | "..")
        && !segment.contains(['/', '\\'])
        && !segment.chars().any(char::is_control)
}

#[cfg(windows)]
fn validate_local_filename(path: &Path) -> Result<()> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow!("Invalid download filename"))?;
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end()
        .to_ascii_uppercase();
    if name.ends_with(['.', ' '])
        || name.contains([':', '<', '>', '"', '|', '?', '*'])
        || matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        || stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
    {
        bail!("This object name is not a valid Windows filename");
    }
    Ok(())
}

fn object_key(path: &str) -> Result<&str> {
    let key = path.strip_prefix('/').unwrap_or(path);
    if key.len() > 1024 || !key.split('/').all(valid_segment) {
        bail!("This path cannot be represented as an S3 object key in Netape");
    }
    Ok(key)
}

fn dir_prefix(path: &str) -> Result<String> {
    if matches!(path, "" | "/") {
        return Ok(String::new());
    }
    let path = path.strip_suffix('/').unwrap_or(path);
    let key = object_key(path)?;
    if key.len() == 1024 {
        bail!("S3 folder prefixes cannot exceed 1024 bytes");
    }
    Ok(format!("{key}/"))
}

fn decode_key(key: &str, encoded: bool) -> Result<std::borrow::Cow<'_, str>> {
    if encoded {
        // MinIO emits '+' for spaces. A literal '+' is escaped as '%2B'.
        if key.contains('+') {
            return Ok(percent_decode_str(&key.replace('+', " "))
                .decode_utf8()
                .context("Invalid UTF-8 in S3 object key")?
                .into_owned()
                .into());
        }
        Ok(percent_decode_str(key)
            .decode_utf8()
            .context("Invalid UTF-8 in S3 object key")?)
    } else {
        Ok(key.into())
    }
}

fn child<'a>(prefix: &str, key: &'a str, directory: bool) -> Option<&'a str> {
    let rest = key.strip_prefix(prefix)?;
    let name = if directory {
        rest.strip_suffix('/')?
    } else {
        rest
    };
    valid_segment(name).then_some(name)
}

struct Progress<'a> {
    id: &'a str,
    total: u64,
    transferred: u64,
    last: Instant,
}

impl<'a> Progress<'a> {
    fn new(id: &'a str, total: u64) -> Self {
        Self {
            id,
            total,
            transferred: 0,
            last: Instant::now(),
        }
    }

    fn advance(&mut self, bytes: u64) {
        self.transferred += bytes;
        if self.last.elapsed() >= Duration::from_millis(100) {
            self.emit();
        }
    }

    fn emit(&mut self) {
        message(json!({
            "method": "progress",
            "params": {"transferId": self.id, "transferred": self.transferred, "total": self.total}
        }));
        self.last = Instant::now();
    }
}

fn message(reply: Value) {
    let mut output = io::stdout().lock();
    let _ = writeln!(output, "{reply}");
    let _ = output.flush();
}

fn string<'a>(params: &'a Value, key: &str) -> Result<&'a str> {
    params
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Missing S3 parameter: {key}"))
}

async fn run(connection: &Connection, method: &str, params: Value) -> Result<Value> {
    match method {
        "list" => {
            Ok(json!({ "entries": connection.list(&dir_prefix(string(&params, "path")?)?).await? }))
        }
        "stat" => Ok(serde_json::to_value(
            connection.stat(string(&params, "path")?).await?,
        )?),
        "mkdir" => {
            let prefix = dir_prefix(string(&params, "path")?)?;
            if !prefix.is_empty() {
                connection.put_empty(&prefix).await?;
            }
            Ok(Value::Null)
        }
        "create_file" => {
            connection
                .put_empty(object_key(string(&params, "path")?)?)
                .await?;
            Ok(Value::Null)
        }
        "rename" => {
            connection
                .rename(string(&params, "from")?, string(&params, "to")?)
                .await?;
            Ok(Value::Null)
        }
        "remove" => {
            let is_dir = params
                .get("isDir")
                .and_then(Value::as_bool)
                .ok_or_else(|| anyhow!("Missing S3 parameter: isDir"))?;
            connection.remove(string(&params, "path")?, is_dir).await?;
            Ok(Value::Null)
        }
        "upload" | "download" => {
            let key = object_key(string(&params, "remotePath")?)?;
            let path = Path::new(string(&params, "localPath")?);
            let id = string(&params, "transferId")?;
            if method == "upload" {
                connection.upload(path, key, id).await?;
            } else {
                connection.download(key, path, id).await?;
            }
            Ok(Value::Null)
        }
        _ => bail!("Unknown S3 plugin command"),
    }
}

#[derive(Deserialize)]
struct Request {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

async fn connect(params: Value) -> Result<(Arc<Connection>, Value)> {
    let config: Config =
        serde_json::from_value(params).map_err(|_| anyhow!("Invalid S3 connection settings"))?;
    let connection = Connection::new(&config)?;
    let prefix = dir_prefix(config.default_dir.trim())?;
    connection.page(&connection.listing(&prefix, 1)).await?;
    let cwd = format!("/{}", prefix.trim_end_matches('/'));
    Ok((Arc::new(connection), json!({ "cwd": cwd })))
}

fn reply(id: u64, result: Result<Value>) {
    match result {
        Ok(result) => message(json!({ "id": id, "ok": true, "result": result })),
        Err(error) => {
            // A reqwest error can carry the signed URL and session token.
            let detail = error
                .chain()
                .find_map(|cause| cause.downcast_ref::<reqwest::Error>())
                .map(|cause| {
                    if cause.is_timeout() {
                        "S3 request timed out"
                    } else if cause.is_connect() {
                        "Could not connect to the S3 endpoint"
                    } else {
                        "S3 request failed while sending or receiving data"
                    }
                });
            let message_text = match detail {
                Some(message) => message.to_owned(),
                None => error.to_string(),
            };
            message(json!({ "id": id, "ok": false, "error": message_text }));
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
        let Ok(request) = serde_json::from_str::<Request>(&line) else {
            continue;
        };
        let Request { id, method, params } = request;
        match method.as_str() {
            "connect" if connection.is_none() => match connect(params).await {
                Ok((session, result)) => {
                    connection = Some(session);
                    reply(id, Ok(result));
                }
                Err(error) => reply(id, Err(error)),
            },
            "close" => {
                reply(id, Ok(Value::Null));
                break;
            }
            _ => {
                if let Some(session) = connection.clone() {
                    requests.spawn(async move { reply(id, run(&session, &method, params).await) });
                } else {
                    reply(id, Err(anyhow!("S3 is not connected")));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_accepts_interleaved_objects_and_prefixes() {
        let page: ListPage = parse_document(
            r#"<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
            <EncodingType>url</EncodingType>
            <Contents><Key>a%2Bb%2520</Key><Size>10</Size></Contents>
            <CommonPrefixes><Prefix>folder%2F</Prefix></CommonPrefixes>
            <Contents><Key>z</Key><Size>20</Size></Contents>
            </ListBucketResult>"#,
            "ListBucketResult",
        )
        .unwrap();
        assert_eq!(page.contents.len(), 2);
        assert_eq!(decode_key(&page.contents[0].key, true).unwrap(), "a+b%20");
        assert_eq!(decode_key("a+%2Bb%2520", true).unwrap(), "a +b%20");
        assert_eq!(
            decode_key(&page.common_prefixes[0].prefix, true).unwrap(),
            "folder/"
        );
    }

    #[test]
    fn selects_aws_and_custom_addressing_without_rewriting_object_keys() {
        let mut config: Config = serde_json::from_value(json!({
            "bucket": "example-bucket", "region": "eu-west-1",
            "accessKeyId": "test", "secretAccessKey": "secret", "sessionToken": "temporary+/="
        }))
        .unwrap();
        let connection = Connection::new(&config).unwrap();
        assert_eq!(
            connection.bucket.base_url().as_str(),
            "https://example-bucket.s3.eu-west-1.amazonaws.com/"
        );
        let signed = connection
            .bucket
            .get_object(Some(&connection.credentials), "a+b/你好%20")
            .sign(SIGNED_FOR);
        assert_eq!(signed.path(), "/a%2Bb/%E4%BD%A0%E5%A5%BD%2520");
        assert!(signed
            .query_pairs()
            .any(|(key, value)| key == "X-Amz-Security-Token" && value == "temporary+/="));

        config.endpoint = "http://127.0.0.1:9000".into();
        assert_eq!(
            Connection::new(&config).unwrap().bucket.base_url().as_str(),
            "http://127.0.0.1:9000/example-bucket/"
        );
        config.addressing = "virtual".into();
        assert!(Connection::new(&config).is_err());
        for invalid in ["//name", "/../name", "/folder//name", "/folder\\name"] {
            assert!(object_key(invalid).is_err());
        }
    }
}
