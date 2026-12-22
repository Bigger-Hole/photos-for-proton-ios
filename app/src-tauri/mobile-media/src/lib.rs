//! Ephemeral encrypted originals. Keys stay in native memory; HTTP reads decrypt
//! one authenticated record at a time, including video ranges. No plaintext files.
use aes_gcm::{
    aead::{Aead, Generate, KeyInit, Payload},
    Aes256Gcm, Key, Nonce,
};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Condvar, Mutex, MutexGuard,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use zeroize::{Zeroize, Zeroizing};

mod ranged;
pub use ranged::RangedFile;
use ranged::RangedReader;

const CHUNK: usize = 262144;
fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
fn locked<T>(value: &Mutex<T>) -> io::Result<MutexGuard<'_, T>> {
    value.lock().map_err(|_| invalid("Media store unavailable"))
}
fn random<const N: usize>() -> [u8; N] {
    let mut key = Key::<Aes256Gcm>::generate();
    let mut bytes = [0u8; N];
    bytes.copy_from_slice(&key[..N]);
    key.as_mut_slice().zeroize();
    bytes
}
fn identifier() -> String {
    random::<16>().iter().map(|b| format!("{b:02x}")).collect()
}
fn aad(id: &str, index: usize, len: u32) -> Vec<u8> {
    let mut out = id.as_bytes().to_vec();
    out.extend_from_slice(&(index as u64).to_be_bytes());
    out.extend_from_slice(&len.to_be_bytes());
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
    pub partial: bool,
}
pub fn resolve_range(header: Option<&str>, size: u64) -> io::Result<ByteRange> {
    let Some(header) = header else {
        return Ok(ByteRange {
            start: 0,
            end: size,
            partial: false,
        });
    };
    if size == 0 || header.len() > 128 || header.contains(',') {
        return Err(invalid("Invalid range"));
    }
    let value = header
        .strip_prefix("bytes=")
        .ok_or_else(|| invalid("Invalid range"))?;
    let (left, right) = value
        .split_once('-')
        .ok_or_else(|| invalid("Invalid range"))?;
    let number = |v: &str| -> io::Result<u64> {
        if v.is_empty() || !v.bytes().all(|b| b.is_ascii_digit()) {
            return Err(invalid("Invalid range"));
        }
        v.parse().map_err(|_| invalid("Invalid range"))
    };
    let (start, end) = if left.is_empty() {
        let suffix = number(right)?;
        if suffix == 0 {
            return Err(invalid("Invalid range"));
        }
        (size.saturating_sub(suffix), size)
    } else {
        let start = number(left)?;
        let end = if right.is_empty() {
            size
        } else {
            number(right)?.saturating_add(1).min(size)
        };
        (start, end)
    };
    if start >= size || start >= end {
        return Err(invalid("Invalid range"));
    }
    Ok(ByteRange {
        start,
        end,
        partial: true,
    })
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Record {
    position: u64,
    offset: u64,
    len: u32,
}
struct MediaFile {
    id: String,
    uid: String,
    revision: String,
    persistent: bool,
    path: PathBuf,
    file: File,
    key: Zeroizing<[u8; 32]>,
    mime: String,
    size: u64,
    records: Vec<Record>,
    playback_size: Option<u64>,
    available: Arc<Condvar>,
    committed: bool,
    revoked: bool,
    failed: bool,
}
#[derive(Debug, Clone)]
pub struct MediaInfo {
    pub size: u64,
    pub mime: String,
}
pub struct MediaStore {
    root: PathBuf,
    files: Mutex<HashMap<String, Arc<Mutex<MediaFile>>>>,
    ranged: Mutex<HashMap<String, Arc<RangedFile>>>,
}
impl MediaStore {
    pub fn new(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&root)?;
        if fs::symlink_metadata(&root)?.file_type().is_symlink() {
            return Err(invalid("Invalid media directory"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        }
        // Prior-process files have no surviving keys. This folder holds only our ciphertext.
        for item in fs::read_dir(&root)? {
            let path = item?.path();
            if path.extension().is_some_and(|v| v == "pfpenc") {
                fs::remove_file(path)?;
            }
        }
        Ok(Self {
            root,
            files: Mutex::new(HashMap::new()),
            ranged: Mutex::new(HashMap::new()),
        })
    }
    fn file(&self, id: &str) -> io::Result<Arc<Mutex<MediaFile>>> {
        locked(&self.files)?
            .get(id)
            .cloned()
            .ok_or_else(|| invalid("Media unavailable"))
    }
    pub fn begin_ranged(&self, mime: &str, size: u64) -> io::Result<String> {
        if !mime.starts_with("video/") || mime.len() > 128 || size == 0
            || usize::try_from(size).is_err()
            || !mime.bytes().all(|b| b.is_ascii_alphanumeric() || b"/+-._".contains(&b))
        {
            return Err(invalid("Unsupported video"));
        }
        let mut files = locked(&self.ranged)?;
        if files.len() >= 8 {
            return Err(invalid("Too many open videos"));
        }
        let id = identifier();
        files.insert(id.clone(), Arc::new(RangedFile::new(MediaInfo { size, mime: mime.into() })));
        Ok(id)
    }
    pub fn ranged(&self, id: &str) -> io::Result<Arc<RangedFile>> {
        locked(&self.ranged)?.get(id).cloned().ok_or_else(|| invalid("Media unavailable"))
    }
    pub fn begin(&self, uid: &str, revision: &str, mime: &str) -> io::Result<String> {
        if uid.is_empty()
            || revision.is_empty()
            || uid.len() > 1024
            || revision.len() > 1024
            || mime.len() > 128
            || !(mime.starts_with("image/") || mime.starts_with("video/")
                || (uid == "editor-audio" && mime.starts_with("audio/")))
            || mime == "image/svg+xml"
            || !mime
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/+-._".contains(&b))
        {
            return Err(invalid("Unsupported media"));
        }
        let mut files = locked(&self.files)?;
        if files.len() >= 8 {
            return Err(invalid("Too many open originals"));
        }
        let id = identifier();
        let path = self.root.join(format!("{id}.pfpenc"));
        let mut options = OpenOptions::new();
        options.create_new(true).read(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&path)?;
        files.insert(
            id.clone(),
            Arc::new(Mutex::new(MediaFile {
                id: id.clone(),
                uid: uid.to_string(),
                revision: revision.to_string(),
                persistent: false,
                path,
                file,
                key: Zeroizing::new(random()),
                mime: mime.to_string(),
                size: 0,
                records: Vec::new(),
                playback_size: None,
                available: Arc::new(Condvar::new()),
                committed: false,
                revoked: false,
                failed: false,
            })),
        );
        Ok(id)
    }
    pub fn write(&self, id: &str, bytes: &[u8]) -> io::Result<()> {
        if bytes.is_empty() || bytes.len() > CHUNK {
            return Err(invalid("Invalid media chunk"));
        }
        let item = self.file(id)?;
        let mut file = locked(&item)?;
        if file.committed || file.revoked || file.failed {
            return Err(invalid("Media unavailable"));
        }
        let nonce = random::<12>();
        let len = bytes.len() as u32;
        let cipher = Aes256Gcm::new_from_slice(file.key.as_ref())
            .map_err(|_| invalid("Invalid media key"))?;
        let ciphertext = cipher
            .encrypt(
                &Nonce::from(nonce),
                Payload {
                    msg: bytes,
                    aad: &aad(id, file.records.len(), len),
                },
            )
            .map_err(|_| invalid("Could not encrypt media"))?;
        let position = file.size;
        if file
            .playback_size
            .is_some_and(|size| position + bytes.len() as u64 > size)
        {
            return Err(invalid("Video exceeded its declared size"));
        }
        let offset = file.file.seek(SeekFrom::End(0))?;
        let written = file
            .file
            .write_all(&len.to_be_bytes())
            .and_then(|_| file.file.write_all(&nonce))
            .and_then(|_| file.file.write_all(&ciphertext));
        if let Err(error) = written {
            file.failed = true;
            return Err(error);
        }
        file.size = file
            .size
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| invalid("Media too large"))?;
        file.records.push(Record {
            position,
            offset,
            len,
        });
        file.available.notify_all();
        Ok(())
    }
    pub fn finish(&self, id: &str) -> io::Result<MediaInfo> {
        let item = self.file(id)?;
        let mut file = locked(&item)?;
        if file.revoked || file.failed || file.committed {
            return Err(invalid("Media unavailable"));
        }
        if file.playback_size.is_some_and(|size| size != file.size) {
            return Err(invalid("Video did not match its declared size"));
        }
        file.file.flush()?;
        file.file.sync_data()?;
        file.committed = true;
        Ok(MediaInfo {
            size: file.size,
            mime: file.mime.clone(),
        })
    }
    pub fn begin_playback(&self, id: &str, size: u64) -> io::Result<()> {
        let item = self.file(id)?;
        let mut file = locked(&item)?;
        if !file.mime.starts_with("video/")
            || file.revoked
            || file.failed
            || file.committed
            || size == 0
            || usize::try_from(size).is_err()
            || file.playback_size.is_some()
            || file.size != 0
        {
            return Err(invalid("Video cannot be streamed"));
        }
        file.playback_size = Some(size);
        Ok(())
    }
    fn playback_info(&self, id: &str) -> io::Result<MediaInfo> {
        let item = self.file(id)?;
        let file = locked(&item)?;
        if file.revoked || file.failed {
            return Err(invalid("Media unavailable"));
        }
        let size = if file.committed {
            file.size
        } else {
            file.playback_size
                .ok_or_else(|| invalid("Media unavailable"))?
        };
        Ok(MediaInfo {
            size,
            mime: file.mime.clone(),
        })
    }
    pub fn info(&self, id: &str) -> io::Result<MediaInfo> {
        let item = self.file(id)?;
        let file = locked(&item)?;
        if !file.committed || file.revoked || file.failed {
            return Err(invalid("Media unavailable"));
        }
        Ok(MediaInfo {
            size: file.size,
            mime: file.mime.clone(),
        })
    }
    pub fn open(&self, id: &str, range: ByteRange) -> io::Result<MediaReader> {
        self.open_reader(id, range, false)
    }
    fn open_reader(&self, id: &str, range: ByteRange, playback: bool) -> io::Result<MediaReader> {
        let item = self.file(id)?;
        let available = {
            let file = locked(&item)?;
            let size = if file.committed {
                Some(file.size)
            } else if playback {
                file.playback_size
            } else {
                None
            };
            if file.revoked
                || file.failed
                || range.start > range.end
                || size.is_none_or(|size| range.end > size)
            {
                return Err(invalid("Media unavailable"));
            }
            file.available.clone()
        };
        Ok(MediaReader {
            file: item,
            available,
            position: range.start,
            end: range.end,
            cached: None,
            bytes: Vec::new(),
        })
    }
    pub fn discard(&self, id: &str) -> io::Result<()> {
        if let Some(file) = locked(&self.ranged)?.remove(id) {
            file.close()?;
        }
        let item = locked(&self.files)?.remove(id);
        if let Some(item) = item {
            let mut file = locked(&item)?;
            file.revoked = true;
            file.available.notify_all();
            file.key.zeroize();
            if file.persistent {
                return Ok(());
            }
            match fs::remove_file(&file.path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
        Ok(())
    }
    pub fn clear(&self) -> io::Result<()> {
        for (_, file) in locked(&self.ranged)?.drain() {
            file.close()?;
        }
        let files: Vec<_> = locked(&self.files)?.drain().map(|(_, file)| file).collect();
        let mut failure = None;
        for item in files {
            let mut file = locked(&item)?;
            file.revoked = true;
            file.available.notify_all();
            file.key.zeroize();
            if file.persistent {
                continue;
            }
            if let Err(error) = fs::remove_file(&file.path) {
                if error.kind() != io::ErrorKind::NotFound {
                    failure = Some(error);
                }
            }
        }
        failure.map_or(Ok(()), Err)
    }
}
impl Drop for MediaStore {
    fn drop(&mut self) {
        let _ = self.clear();
    }
}

pub struct MediaReader {
    file: Arc<Mutex<MediaFile>>,
    available: Arc<Condvar>,
    position: u64,
    end: u64,
    cached: Option<usize>,
    bytes: Vec<u8>,
}
impl Read for MediaReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let mut file = locked(&self.file)?;
        if out.is_empty() || self.position >= self.end {
            return Ok(0);
        }
        let deadline = Instant::now() + Duration::from_secs(35);
        while !file.revoked && !file.failed && !file.committed && self.position >= file.size {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Video data unavailable",
                ));
            }
            file = self
                .available
                .wait_timeout(file, remaining)
                .map_err(|_| invalid("Media store unavailable"))?
                .0;
        }
        if file.revoked || file.failed {
            self.bytes.zeroize();
            return Err(invalid("Media locked"));
        }
        let index = file
            .records
            .partition_point(|r| r.position + r.len as u64 <= self.position);
        let record = file
            .records
            .get(index)
            .cloned()
            .ok_or_else(|| invalid("Missing media record"))?;
        if self.cached != Some(index) {
            self.bytes.zeroize();
            let mut header = [0u8; 16];
            file.file.seek(SeekFrom::Start(record.offset))?;
            file.file.read_exact(&mut header)?;
            if header[..4] != record.len.to_be_bytes() {
                return Err(invalid("Invalid media record"));
            }
            let mut bytes = vec![0; record.len as usize + 16];
            file.file.read_exact(&mut bytes)?;
            let cipher = Aes256Gcm::new_from_slice(file.key.as_ref())
                .map_err(|_| invalid("Invalid media key"))?;
            let nonce =
                Nonce::try_from(&header[4..]).map_err(|_| invalid("Invalid media nonce"))?;
            self.bytes = cipher
                .decrypt(
                    &nonce,
                    Payload {
                        msg: &bytes,
                        aad: &aad(&file.id, index, record.len),
                    },
                )
                .map_err(|_| invalid("Media authentication failed"))?;
            self.cached = Some(index);
        }
        let offset = (self.position - record.position) as usize;
        let count = out
            .len()
            .min(self.bytes.len() - offset)
            .min((self.end - self.position).try_into().unwrap_or(usize::MAX));
        out[..count].copy_from_slice(&self.bytes[offset..offset + count]);
        self.position += count as u64;
        Ok(count)
    }
}
impl Drop for MediaReader {
    fn drop(&mut self) {
        self.bytes.zeroize();
    }
}

fn header(name: &str, value: impl AsRef<[u8]>) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_ref()).expect("validated media header")
}
fn serve(request: Request, store: &MediaStore, token: &str, port: u16) {
    let reject = |request: Request, code| {
        let _ = request.respond(
            Response::empty(StatusCode(code)).with_header(header("Cache-Control", "no-store")),
        );
    };
    if request.method() != &Method::Get && request.method() != &Method::Head {
        reject(request, 405);
        return;
    }
    let host = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Host"))
        .map(|h| h.value.as_str());
    if host != Some(format!("127.0.0.1:{port}").as_str()) {
        reject(request, 403);
        return;
    }
    let parts: Vec<_> = request.url().split('/').collect();
    if parts.len() != 3 || !bool::from(parts[1].as_bytes().ct_eq(token.as_bytes())) {
        reject(request, 404);
        return;
    }
    let id = parts[2];
    let ranged = store.ranged(id).ok();
    let info = ranged.as_ref().map(|file| file.info.clone()).map_or_else(|| store.playback_info(id), Ok);
    let Ok(info) = info else {
        reject(request, 404);
        return;
    };
    let requested = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Range"))
        .map(|h| h.value.as_str());
    let Ok(range) = resolve_range(requested, info.size) else {
        let _ = request.respond(
            Response::empty(StatusCode(416))
                .with_header(header("Content-Range", format!("bytes */{}", info.size))),
        );
        return;
    };
    let reader: Box<dyn Read + Send> = if let Some(file) = ranged {
        Box::new(RangedReader::new(file, range))
    } else if let Ok(reader) = store.open_reader(id, range, true) {
        Box::new(reader)
    } else {
        reject(request, 404);
        return;
    };
    let mut headers = vec![
        header("Content-Type", info.mime),
        header("Cache-Control", "no-store"),
        header("Accept-Ranges", "bytes"),
        header("X-Content-Type-Options", "nosniff"),
        header("Access-Control-Allow-Origin", "tauri://localhost"),
    ];
    if range.partial {
        headers.push(header(
            "Content-Range",
            format!("bytes {}-{}/{}", range.start, range.end - 1, info.size),
        ));
    }
    let response = Response::new(
        StatusCode(if range.partial { 206 } else { 200 }),
        headers,
        reader,
        Some((range.end - range.start) as usize),
        None,
    )
    .with_chunked_threshold(usize::MAX);
    let _ = request.respond(response);
}

pub struct MediaServer {
    store: Arc<MediaStore>,
    server: Arc<Server>,
    token: String,
    port: u16,
    stopping: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}
impl MediaServer {
    pub fn new(root: PathBuf) -> io::Result<Self> {
        let store = Arc::new(MediaStore::new(root)?);
        let server = Arc::new(
            Server::http(("127.0.0.1", 0))
                .map_err(|_| invalid("Could not start private media server"))?,
        );
        let port = server
            .server_addr()
            .to_ip()
            .ok_or_else(|| invalid("Invalid media address"))?
            .port();
        let token = format!("{}{}", identifier(), identifier());
        let stopping = Arc::new(AtomicBool::new(false));
        let (serve_store, listener, secret, stop) = (
            store.clone(),
            server.clone(),
            token.clone(),
            stopping.clone(),
        );
        let worker = std::thread::spawn(move || {
            let active = Arc::new(AtomicUsize::new(0));
            while !stop.load(Ordering::Acquire) {
                let Ok(Some(request)) = listener.recv_timeout(Duration::from_millis(500)) else {
                    continue;
                };
                if active.fetch_add(1, Ordering::AcqRel) >= 8 {
                    active.fetch_sub(1, Ordering::AcqRel);
                    let _ = request.respond(Response::empty(StatusCode(503)));
                    continue;
                }
                let (store, token, active) = (serve_store.clone(), secret.clone(), active.clone());
                std::thread::spawn(move || {
                    serve(request, &store, &token, port);
                    active.fetch_sub(1, Ordering::AcqRel);
                });
            }
        });
        Ok(Self {
            store,
            server,
            token,
            port,
            stopping,
            worker: Some(worker),
        })
    }
    pub fn store(&self) -> &MediaStore {
        &self.store
    }
    pub fn url(&self, id: &str) -> String {
        format!("http://127.0.0.1:{}/{}/{}", self.port, self.token, id)
    }
}
impl Drop for MediaServer {
    fn drop(&mut self) {
        let _ = self.store.clear();
        self.stopping.store(true, Ordering::Release);
        self.server.unblock();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

mod offline;
pub use offline::{OfflineInfo, OfflineMetadata, OfflineStore};
