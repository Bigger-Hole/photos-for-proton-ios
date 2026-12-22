use base64::{engine::general_purpose::STANDARD, Engine};
use photos_mobile_media::{MediaServer, OfflineMetadata, OfflineStore};
use serde_json::{json, Value};
use std::ffi::{c_char, CStr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use tauri::{Manager, State};

pub struct MobileMediaState {
    server: MediaServer,
    enabled: Mutex<bool>,
    epoch: AtomicU64,
    offline_epoch: AtomicU64,
    offline: Mutex<Option<Arc<OfflineStore>>>,
}
static NATIVE_MEDIA: OnceLock<Weak<MobileMediaState>> = OnceLock::new();

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let server = MediaServer::new(app.path().app_cache_dir()?.join("pfp-mobile-media"))?;
    let state = Arc::new(MobileMediaState {
        server,
        enabled: Mutex::new(false),
        epoch: AtomicU64::new(0),
        offline_epoch: AtomicU64::new(0),
        offline: Mutex::new(None),
    });
    let _ = NATIVE_MEDIA.set(Arc::downgrade(&state));
    app.manage(state);
    Ok(())
}

// The native privacy cover revokes media synchronously, before JavaScript can suspend.
#[unsafe(no_mangle)]
pub extern "C" fn pfp_set_mobile_media_enabled(enabled: i32) {
    if let Some(state) = NATIVE_MEDIA.get().and_then(Weak::upgrade) {
        let mut flag = state
            .enabled
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *flag = enabled != 0;
        if enabled == 0 {
            state.epoch.fetch_add(1, Ordering::SeqCst);
            let _ = state.server.store().clear();
            let _ = state.offline.lock().map(|mut scope| scope.take());
        }
    }
}

/// Called only by Swift after its native authenticated account binding succeeds.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pfp_set_offline_scope(
    root: *const c_char,
    key: *const u8,
    length: usize,
) -> i32 {
    if root.is_null() || key.is_null() || length != 32 {
        return 0;
    }
    let Some(state) = NATIVE_MEDIA.get().and_then(Weak::upgrade) else {
        return 0;
    };
    let Ok(enabled) = state.enabled.lock() else {
        return 0;
    };
    if !*enabled {
        return 0;
    }
    let Ok(root_text) = unsafe { CStr::from_ptr(root) }.to_str() else {
        return 0;
    };
    if root_text.len() > 4096 {
        return 0;
    }
    let path = PathBuf::from(root_text);
    if !path.is_absolute()
        || !path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return 0;
    }
    let mut secret = [0u8; 32];
    secret.copy_from_slice(unsafe { std::slice::from_raw_parts(key, 32) });
    let store = OfflineStore::new(path, secret);
    secret.fill(0);
    let Ok(store) = store else {
        return 0;
    };
    let Ok(mut scope) = state.offline.lock() else {
        return 0;
    };
    *scope = Some(Arc::new(store));
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn pfp_mobile_media_epoch() -> u64 {
    NATIVE_MEDIA
        .get()
        .and_then(Weak::upgrade)
        .map(|state| state.epoch.load(Ordering::SeqCst))
        .unwrap_or(u64::MAX)
}

/// Native-only bridge for the system share sheet and ImageIO. No file path is accepted from JS.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pfp_export_media(
    handle: *const c_char,
    destination: *const c_char,
) -> i32 {
    use std::io::{Read, Write};
    if handle.is_null() || destination.is_null() {
        return 0;
    }
    let Some(state) = NATIVE_MEDIA.get().and_then(Weak::upgrade) else {
        return 0;
    };
    let epoch = state.epoch.load(Ordering::SeqCst);
    let active = || {
        state.epoch.load(Ordering::SeqCst) == epoch
            && state.enabled.lock().map(|flag| *flag).unwrap_or(false)
    };
    let result = (|| -> Result<(), Box<dyn std::error::Error>> {
        if !active() {
            return Err("Media locked".into());
        }
        let id = unsafe { CStr::from_ptr(handle) }.to_str()?;
        let path = unsafe { CStr::from_ptr(destination) }.to_str()?;
        let store = state.server.store();
        let info = store.info(id)?;
        let mut reader = store.open(
            id,
            photos_mobile_media::ByteRange {
                start: 0,
                end: info.size,
                partial: false,
            },
        )?;
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)?;
        let mut bytes = zeroize::Zeroizing::new(vec![0u8; 256 * 1024]);
        loop {
            if !active() {
                return Err("Media locked".into());
            }
            let count = reader.read(&mut bytes)?;
            if count == 0 {
                break;
            }
            output.write_all(&bytes[..count])?;
        }
        output.sync_all()?;
        if !active() {
            return Err("Media locked".into());
        }
        Ok(())
    })();
    if result.is_ok() {
        1
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pfp_import_media(
    source: *const c_char,
    mime: *const c_char,
    expected_epoch: u64,
    output: *mut c_char,
    capacity: usize,
) -> i32 {
    use std::io::Read;
    if source.is_null() || mime.is_null() || output.is_null() || capacity < 65 {
        return 0;
    }
    let Some(state) = NATIVE_MEDIA.get().and_then(Weak::upgrade) else {
        return 0;
    };
    let epoch = state.epoch.load(Ordering::SeqCst);
    let active = || {
        state.epoch.load(Ordering::SeqCst) == epoch
            && state.enabled.lock().map(|flag| *flag).unwrap_or(false)
    };
    if epoch != expected_epoch {
        return 0;
    }
    let store = state.server.store();
    let mut created: Option<String> = None;
    let result = (|| -> Result<(), Box<dyn std::error::Error>> {
        if !active() {
            return Err("Media locked".into());
        }
        let path = unsafe { CStr::from_ptr(source) }.to_str()?;
        let mime = unsafe { CStr::from_ptr(mime) }.to_str()?;
        let mut file = std::fs::File::open(path)?;
        let id = store.begin("native-render", "native-render", mime)?;
        created = Some(id.clone());
        let mut bytes = zeroize::Zeroizing::new(vec![0u8; 256 * 1024]);
        loop {
            let count = file.read(&mut bytes)?;
            if count == 0 {
                break;
            }
            let flag = state.enabled.lock().map_err(|_| "Media locked")?;
            if !*flag || state.epoch.load(Ordering::SeqCst) != epoch {
                return Err("Media locked".into());
            }
            store.write(&id, &bytes[..count])?;
        }
        let flag = state.enabled.lock().map_err(|_| "Media locked")?;
        if !*flag || state.epoch.load(Ordering::SeqCst) != epoch {
            return Err("Media locked".into());
        }
        store.finish(&id)?;
        if id.len() + 1 > capacity {
            return Err("Invalid native handle".into());
        }
        unsafe {
            std::ptr::copy_nonoverlapping(id.as_ptr(), output.cast::<u8>(), id.len());
            *output.add(id.len()) = 0;
        }
        Ok(())
    })();
    if result.is_ok() {
        1
    } else {
        if let Some(id) = created {
            let _ = store.discard(&id);
        }
        0
    }
}

fn text<'a>(payload: &'a Value, name: &str) -> Result<&'a str, String> {
    payload
        .get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| "Invalid media request".to_string())
}

#[tauri::command]
pub async fn mobile_media(
    state: State<'_, Arc<MobileMediaState>>,
    payload: Value,
) -> Result<Value, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let action = text(&payload, "action")?;
        if action=="offline_cancel"{state.offline_epoch.fetch_add(1,Ordering::SeqCst);return Ok(json!({}));}
        let enabled = state.enabled.lock().map_err(|_| "Media locked".to_string())?;
        if !matches!(action, "clear" | "discard") && !*enabled { return Err("Media locked".to_string()); }
        let store = state.server.store();
        match action {
            "begin" => {
                let handle = store.begin(text(&payload, "uid")?, text(&payload, "revision")?, text(&payload, "mime")?).map_err(|_| "Could not stage original".to_string())?;
                Ok(json!({ "handle": handle }))
            }
            "write" => {
                let data = text(&payload, "data")?;
                if data.len() > 349528 { return Err("Media chunk too large".to_string()); }
                let bytes = STANDARD.decode(data).map_err(|_| "Invalid media chunk".to_string())?;
                store.write(text(&payload, "handle")?, &bytes).map_err(|_| "Could not save original chunk".to_string())?;
                Ok(json!({}))
            }
            "range_begin" => {
                let size = payload.get("size").and_then(Value::as_u64).ok_or("Invalid video size")?;
                let handle = store.begin_ranged(text(&payload, "mime")?, size).map_err(|_| "Could not stream video")?;
                Ok(json!({ "handle": handle, "url": state.server.url(&handle), "size": size }))
            }
            "range_next" => {
                let reader = store.ranged(text(&payload, "handle")?).map_err(|_| "Video closed")?;
                drop(enabled);
                let job = reader.next().map_err(|_| "Video closed")?;
                Ok(job.map_or(Value::Null, |job| json!({ "id": job.id, "offset": job.offset, "length": job.length })))
            }
            "range_reply" => {
                let data = text(&payload, "data")?;
                if data.len() > 349528 { return Err("Media chunk too large".into()); }
                let bytes = zeroize::Zeroizing::new(STANDARD.decode(data).map_err(|_| "Invalid media chunk")?);
                let id = payload.get("id").and_then(Value::as_u64).ok_or("Invalid range request")?;
                let reader = store.ranged(text(&payload, "handle")?).map_err(|_| "Video closed")?;
                reader.reply(id, bytes).map_err(|_| "Could not deliver video range")?;
                Ok(json!({}))
            }
            "begin_playback" => {
                let handle = text(&payload, "handle")?;
                let size = payload.get("size").and_then(Value::as_u64).ok_or("Invalid video size")?;
                store.begin_playback(handle, size).map_err(|_| "Could not stream video")?;
                Ok(json!({ "url": state.server.url(handle), "size": size }))
            }
            "finish" => {
                let handle = text(&payload, "handle")?;
                let info = store.finish(handle).map_err(|_| "Could not finish original".to_string())?;
                Ok(json!({ "url": state.server.url(handle), "size": info.size }))
            }
            "offline_thumbnails" | "offline_list" | "offline_pin" | "offline_open" | "offline_remove" => {
                let epoch=state.epoch.load(Ordering::SeqCst);
                let scope=state.offline.lock().map_err(|_|"Offline storage unavailable")?.clone().ok_or("Unlock account data before using offline files")?;
                let active=||state.epoch.load(Ordering::SeqCst)==epoch && state.enabled.lock().map(|value|*value).unwrap_or(false);
                drop(enabled);
                match action {
                    "offline_thumbnails"=>{let uids=payload.get("uids").and_then(Value::as_array).ok_or("Invalid thumbnail list")?;if uids.len()>8{return Err("Too many thumbnails".into());}let mut rows=Vec::new();for uid in uids{let uid=uid.as_str().ok_or("Invalid item")?;if let Some(bytes)=scope.thumbnail(uid).map_err(|_|"Could not read offline thumbnail")?{rows.push(json!({"uid":uid,"data":STANDARD.encode(bytes)}));}}if !active(){return Err("Media locked".into());}Ok(json!(rows))}
                    "offline_list"=>{let result=scope.list().map_err(|_|"Could not read offline files")?;if !active(){return Err("Media locked".into());}Ok(json!(result))}
                    "offline_pin"=>{let download_epoch=state.offline_epoch.load(Ordering::SeqCst);let pin_active=||active()&&state.offline_epoch.load(Ordering::SeqCst)==download_epoch;let info=scope.pin(store,text(&payload,"handle")?,serde_json::from_value::<OfflineMetadata>(payload.get("metadata").cloned().unwrap_or(json!({}))).map_err(|_|"Invalid offline metadata")?,payload.get("thumbnail").and_then(Value::as_str).map(|data|{if data.len()>349528{return Err("Thumbnail too large");}STANDARD.decode(data).map_err(|_|"Invalid thumbnail")}).transpose()?,pin_active).map_err(|_|"Could not keep original offline")?;Ok(json!(info))}
                    "offline_open"=>{let prepared=scope.prepare(text(&payload,"uid")?).map_err(|_|"Original is not available offline")?;let enabled=state.enabled.lock().map_err(|_|"Media locked")?;if !*enabled||state.epoch.load(Ordering::SeqCst)!=epoch{return Err("Media locked".into());}let (handle,info)=scope.activate(store,prepared).map_err(|_|"Could not open offline original")?;Ok(json!({"url":state.server.url(&handle),"size":info.size,"mime":info.mime,"revision":info.revision,"name":info.name,"captureTime":info.capture_time,"tags":info.tags,"handle":handle}))}
                    "offline_remove"=>{let uid=text(&payload,"uid")?;scope.remove(uid).map_err(|_|"Could not remove offline copy")?;Ok(json!({}))}
                    _=>Err("Invalid offline action".into())
                }
            }
            "discard" => { store.discard(text(&payload, "handle")?).map_err(|_| "Could not discard original".to_string())?; Ok(json!({})) }
            "clear" => { store.clear().map_err(|_| "Could not clear originals".to_string())?; Ok(json!({})) }
            _ => Err("Unsupported media action".to_string()),
        }
    }).await.map_err(|_| "Media operation stopped".to_string())?
}
