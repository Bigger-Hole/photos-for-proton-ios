//! Persistent encrypted originals. Account keys are supplied only by the native
//! authenticated Keychain binding, and fresh serving handles are issued on open.
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Manifest {
    version: u32,
    id: String,
    uid: String,
    revision: String,
    mime: String,
    size: u64,
    key: [u8; 32],
    records: Vec<Record>,
    #[serde(default)]
    name: String,
    #[serde(default)]
    capture_time: i64,
    #[serde(default)]
    tags: Vec<i32>,
}
impl Drop for Manifest {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineInfo {
    pub uid: String,
    pub revision: String,
    pub mime: String,
    pub size: u64,
    pub name: String,
    pub capture_time: i64,
    pub tags: Vec<i32>,
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineMetadata {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub capture_time: i64,
    #[serde(default)]
    pub tags: Vec<i32>,
}
impl Manifest {
    fn info(&self) -> OfflineInfo {
        OfflineInfo {
            uid: self.uid.clone(),
            revision: self.revision.clone(),
            mime: self.mime.clone(),
            size: self.size,
            name: self.name.clone(),
            capture_time: self.capture_time,
            tags: self.tags.clone(),
        }
    }
}
pub struct PreparedOffline {
    path: PathBuf,
    value: Manifest,
}
pub struct OfflineStore {
    root: PathBuf,
    key: Zeroizing<[u8; 32]>,
    gate: Mutex<()>,
}
fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
impl OfflineStore {
    pub fn new(root: PathBuf, key: [u8; 32]) -> io::Result<Self> {
        fs::create_dir_all(&root)?;
        if fs::symlink_metadata(&root)?.file_type().is_symlink() {
            return Err(invalid("Invalid offline directory"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        }
        Ok(Self {
            root,
            key: Zeroizing::new(key),
            gate: Mutex::new(()),
        })
    }
    fn path(&self, id: &str, extension: &str) -> io::Result<PathBuf> {
        if !valid_id(id) {
            return Err(invalid("Invalid offline id"));
        }
        Ok(self.root.join(format!("{id}.{extension}")))
    }
    fn associated(&self, id: &str) -> Vec<u8> {
        format!("PhotosForProton:offline:1:{id}").into_bytes()
    }
    fn read(&self, id: &str) -> io::Result<Manifest> {
        let path = self.path(id, "pfpmeta")?;
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() || meta.len() > 8 * 1024 * 1024 || meta.len() < 29 {
            return Err(invalid("Invalid offline manifest"));
        }
        let bytes = fs::read(path)?;
        if bytes[0] != 1 {
            return Err(invalid("Unsupported offline manifest"));
        }
        let cipher = Aes256Gcm::new_from_slice(self.key.as_ref())
            .map_err(|_| invalid("Invalid offline key"))?;
        let plain = Zeroizing::new(
            cipher
                .decrypt(
                    &Nonce::try_from(&bytes[1..13])
                        .map_err(|_| invalid("Invalid offline nonce"))?,
                    Payload {
                        msg: &bytes[13..],
                        aad: &self.associated(id),
                    },
                )
                .map_err(|_| invalid("Offline metadata could not be verified"))?,
        );
        let value: Manifest =
            serde_json::from_slice(&plain).map_err(|_| invalid("Invalid offline metadata"))?;
        if value.version != 1 || value.id != id || value.uid.is_empty() || value.revision.is_empty()
        {
            return Err(invalid("Invalid offline metadata"));
        }
        let mut position = 0u64;
        let mut offset = 0u64;
        for record in &value.records {
            if record.position != position
                || record.offset != offset
                || record.len == 0
                || record.len as usize > CHUNK
            {
                return Err(invalid("Invalid offline record"));
            }
            position = position
                .checked_add(record.len as u64)
                .ok_or_else(|| invalid("Offline media too large"))?;
            offset = offset
                .checked_add(record.len as u64 + 32)
                .ok_or_else(|| invalid("Offline media too large"))?;
        }
        let data = fs::symlink_metadata(self.path(id, "pfpdata")?)?;
        if data.file_type().is_symlink() || position != value.size || offset != data.len() {
            return Err(invalid("Offline media is incomplete"));
        }
        Ok(value)
    }
    fn ids(&self) -> io::Result<Vec<String>> {
        let mut out = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let path = entry?.path();
            if path.extension().is_some_and(|ext| ext == "pfpmeta") {
                let id = path
                    .file_stem()
                    .and_then(|id| id.to_str())
                    .ok_or_else(|| invalid("Invalid offline file"))?;
                if !valid_id(id) {
                    return Err(invalid("Invalid offline id"));
                }
                out.push(id.to_string());
            }
        }
        Ok(out)
    }
    pub fn list(&self) -> io::Result<Vec<OfflineInfo>> {
        let _gate = locked(&self.gate)?;
        let mut out = Vec::new();
        for id in self.ids()? {
            out.push(self.read(&id)?.info());
        }
        Ok(out)
    }
    pub fn pin(
        &self,
        store: &MediaStore,
        handle: &str,
        metadata: OfflineMetadata,
        thumbnail: Option<Vec<u8>>,
        active: impl Fn() -> bool,
    ) -> io::Result<OfflineInfo> {
        let _gate = locked(&self.gate)?;
        if metadata.name.len() > 4096 || metadata.tags.len() > 32 {
            return Err(invalid("Invalid offline metadata"));
        }
        if !active() {
            return Err(invalid("Media locked"));
        }
        let item = store.file(handle)?;
        let (manifest, mut source) = {
            let file = locked(&item)?;
            if !file.committed || file.revoked || file.failed {
                return Err(invalid("Media unavailable"));
            }
            (
                Manifest {
                    version: 1,
                    id: file.id.clone(),
                    uid: file.uid.clone(),
                    revision: file.revision.clone(),
                    mime: file.mime.clone(),
                    size: file.size,
                    key: *file.key,
                    records: file.records.clone(),
                    name: metadata.name,
                    capture_time: metadata.capture_time,
                    tags: metadata.tags,
                },
                File::open(&file.path)?,
            )
        };
        let mut previous = Vec::new();
        for id in self.ids()? {
            if !active() {
                return Err(invalid("Media locked"));
            }
            let existing = self.read(&id)?;
            if existing.uid == manifest.uid {
                if existing.revision == manifest.revision {
                    return Ok(existing.info());
                }
                previous.push(id);
            }
        }
        let data_path = self.path(&manifest.id, "pfpdata")?;
        let meta_path = self.path(&manifest.id, "pfpmeta")?;
        let temporary = self.path(&manifest.id, "pfptmp")?;
        let result = (|| {
            let mut destination = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&data_path)?;
            let mut chunk = vec![0; CHUNK];
            loop {
                if !active() {
                    return Err(invalid("Media locked"));
                }
                let count = source.read(&mut chunk)?;
                if count == 0 {
                    break;
                }
                destination.write_all(&chunk[..count])?;
            }
            destination.sync_all()?;
            if let Some(thumbnail) = thumbnail {
                if thumbnail.len() > 262144 {
                    return Err(invalid("Offline thumbnail too large"));
                }
                let nonce = random::<12>();
                let cipher = Aes256Gcm::new_from_slice(self.key.as_ref())
                    .map_err(|_| invalid("Invalid offline key"))?;
                let sealed = cipher
                    .encrypt(
                        &Nonce::from(nonce),
                        Payload {
                            msg: &thumbnail,
                            aad: format!("PhotosForProton:offline:thumb:1:{}", manifest.id)
                                .as_bytes(),
                        },
                    )
                    .map_err(|_| invalid("Could not seal thumbnail"))?;
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(self.path(&manifest.id, "pfpthumb")?)?;
                file.write_all(&[1])?;
                file.write_all(&nonce)?;
                file.write_all(&sealed)?;
                file.sync_all()?;
            }
            let plain = Zeroizing::new(
                serde_json::to_vec(&manifest)
                    .map_err(|_| invalid("Could not encode offline metadata"))?,
            );
            if plain.len() > 8 * 1024 * 1024 {
                return Err(invalid("Offline manifest too large"));
            }
            let nonce = random::<12>();
            let cipher = Aes256Gcm::new_from_slice(self.key.as_ref())
                .map_err(|_| invalid("Invalid offline key"))?;
            let encrypted = cipher
                .encrypt(
                    &Nonce::from(nonce),
                    Payload {
                        msg: &plain,
                        aad: &self.associated(&manifest.id),
                    },
                )
                .map_err(|_| invalid("Could not seal offline metadata"))?;
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            file.write_all(&[1])?;
            file.write_all(&nonce)?;
            file.write_all(&encrypted)?;
            file.sync_all()?;
            if !active() {
                return Err(invalid("Media locked"));
            }
            fs::rename(&temporary, &meta_path)?;
            Ok(manifest.info())
        })();
        if result.is_err() {
            let _ = fs::remove_file(data_path);
            let _ = fs::remove_file(temporary);
            let _ = fs::remove_file(self.path(&manifest.id, "pfpthumb")?);
            return result;
        }
        for old in previous.iter().filter(|id| **id != manifest.id) {
            let _ = fs::remove_file(self.path(old, "pfpmeta")?);
            let _ = fs::remove_file(self.path(old, "pfpdata")?);
            let _ = fs::remove_file(self.path(old, "pfpthumb")?);
        }
        result
    }
    pub fn thumbnail(&self, uid: &str) -> io::Result<Option<Vec<u8>>> {
        let _gate = locked(&self.gate)?;
        for id in self.ids()? {
            let value = self.read(&id)?;
            if value.uid != uid {
                continue;
            }
            let path = self.path(&id, "pfpthumb")?;
            if !path.exists() {
                return Ok(None);
            }
            let meta = fs::symlink_metadata(&path)?;
            if meta.file_type().is_symlink() || meta.len() < 29 || meta.len() > 262144 + 29 {
                return Err(invalid("Invalid offline thumbnail"));
            }
            let bytes = fs::read(path)?;
            if bytes[0] != 1 {
                return Err(invalid("Unsupported thumbnail"));
            }
            let cipher = Aes256Gcm::new_from_slice(self.key.as_ref())
                .map_err(|_| invalid("Invalid offline key"))?;
            return cipher
                .decrypt(
                    &Nonce::try_from(&bytes[1..13]).map_err(|_| invalid("Invalid nonce"))?,
                    Payload {
                        msg: &bytes[13..],
                        aad: format!("PhotosForProton:offline:thumb:1:{id}").as_bytes(),
                    },
                )
                .map(Some)
                .map_err(|_| invalid("Thumbnail could not be verified"));
        }
        Ok(None)
    }
    pub fn prepare(&self, uid: &str) -> io::Result<PreparedOffline> {
        let _gate = locked(&self.gate)?;
        for id in self.ids()? {
            let value = self.read(&id)?;
            if value.uid == uid {
                return Ok(PreparedOffline {
                    path: self.path(&value.id, "pfpdata")?,
                    value,
                });
            }
        }
        Err(invalid("Original is not downloaded"))
    }
    pub fn activate(
        &self,
        store: &MediaStore,
        prepared: PreparedOffline,
    ) -> io::Result<(String, OfflineInfo)> {
        let value = &prepared.value;
        let handle = store.begin(&value.uid, &value.revision, &value.mime)?;
        let item = store.file(&handle)?;
        let mut file = locked(&item)?;
        let old = file.path.clone();
        let source = File::open(&prepared.path)?;
        file.id = value.id.clone();
        file.path = prepared.path.clone();
        file.file = source;
        file.key = Zeroizing::new(value.key);
        file.size = value.size;
        file.records = value.records.clone();
        file.committed = true;
        file.persistent = true;
        let _ = fs::remove_file(old);
        Ok((handle, value.info()))
    }
    pub fn remove(&self, uid: &str) -> io::Result<()> {
        let _gate = locked(&self.gate)?;
        for id in self.ids()? {
            let value = self.read(&id)?;
            if value.uid == uid {
                fs::remove_file(self.path(&value.id, "pfpmeta")?)?;
                fs::remove_file(self.path(&value.id, "pfpdata")?)?;
                let _ = fs::remove_file(self.path(&value.id, "pfpthumb")?);
            }
        }
        Ok(())
    }
}
impl MediaStore {
    pub fn evict_uid(&self, uid: &str) -> io::Result<()> {
        let ids: Vec<String> = {
            let files = locked(&self.files)?;
            let mut ids = Vec::new();
            for (id, file) in files.iter() {
                if locked(file)?.uid == uid {
                    ids.push(id.clone());
                }
            }
            ids
        };
        for id in ids {
            self.discard(&id)?;
        }
        Ok(())
    }
}
