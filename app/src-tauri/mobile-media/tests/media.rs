use photos_mobile_media::{resolve_range, ByteRange, MediaServer, MediaStore};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let p = std::env::temp_dir().join(format!(
            "pfp-ios-media-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn encrypts_bounded_records_and_serves_only_verified_commits() {
    let temp = Temp::new();
    let store = MediaStore::new(temp.0.clone()).unwrap();
    let handle = store.begin("photo", "revision", "image/jpeg").unwrap();
    assert!(store.info(&handle).is_err());
    assert!(store.write(&handle, &vec![7; 262145]).is_err());
    for chunk in vec![7u8; 700000].chunks(262144) {
        store.write(&handle, chunk).unwrap();
    }
    let info = store.finish(&handle).unwrap();
    assert_eq!(info.size, 700000);
    let encrypted = fs::read(
        fs::read_dir(&temp.0)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path(),
    )
    .unwrap();
    assert!(!encrypted.windows(64).any(|v| v == [7u8; 64]));
    let mut reader = store
        .open(&handle, resolve_range(None, info.size).unwrap())
        .unwrap();
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, vec![7u8; 700000]);
}
#[test]
fn refuses_tampered_ciphertext_and_stale_reader_handles() {
    let temp = Temp::new();
    let store = MediaStore::new(temp.0.clone()).unwrap();
    let handle = store.begin("photo", "revision", "image/jpeg").unwrap();
    store.write(&handle, &[9; 200]).unwrap();
    store.finish(&handle).unwrap();
    let mut reader = store
        .open(&handle, resolve_range(None, 200).unwrap())
        .unwrap();
    let mut first = [0; 2];
    reader.read_exact(&mut first).unwrap();
    store.clear().unwrap();
    assert!(reader.read(&mut first).is_err());
    assert!(store.info(&handle).is_err());
    let handle = store.begin("photo", "revision", "image/jpeg").unwrap();
    store.write(&handle, &[9; 200]).unwrap();
    store.finish(&handle).unwrap();
    let path = fs::read_dir(&temp.0)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let mut file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .unwrap();
    file.seek(SeekFrom::Start(40)).unwrap();
    let mut byte = [0];
    file.read_exact(&mut byte).unwrap();
    file.seek(SeekFrom::Start(40)).unwrap();
    file.write_all(&[byte[0] ^ 1]).unwrap();
    let mut reader = store
        .open(&handle, resolve_range(None, 200).unwrap())
        .unwrap();
    assert!(reader.read_to_end(&mut Vec::new()).is_err());
}
#[test]
fn supports_single_suffix_and_open_ranges_but_rejects_invalid_or_multi_ranges() {
    assert_eq!(
        resolve_range(Some("bytes=5-9"), 20).unwrap(),
        ByteRange {
            start: 5,
            end: 10,
            partial: true
        }
    );
    assert_eq!(
        resolve_range(Some("bytes=-4"), 20).unwrap(),
        ByteRange {
            start: 16,
            end: 20,
            partial: true
        }
    );
    assert_eq!(
        resolve_range(Some("bytes=18-"), 20).unwrap(),
        ByteRange {
            start: 18,
            end: 20,
            partial: true
        }
    );
    for value in [
        "bytes=20-",
        "bytes=9-3",
        "bytes=-0",
        "bytes=0-1,4-5",
        "wat",
        "bytes=x-9",
    ] {
        assert!(resolve_range(Some(value), 20).is_err(), "{value}");
    }
}
#[test]
fn private_loopback_url_streams_a_range_without_exposing_paths() {
    let temp = Temp::new();
    let server = MediaServer::new(temp.0.clone()).unwrap();
    let store = server.store();
    let handle = store
        .begin("../../private", "revision", "video/mp4")
        .unwrap();
    store.write(&handle, b"abcdef").unwrap();
    store.finish(&handle).unwrap();
    let url = server.url(&handle);
    assert!(!url.contains("private"));
    let address = url.strip_prefix("http://").unwrap();
    let (authority, path) = address.split_once('/').unwrap();
    let mut connection = std::net::TcpStream::connect(authority).unwrap();
    connection
        .set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .unwrap();
    write!(connection,"GET /{path} HTTP/1.1\r\nHost: {authority}\r\nRange: bytes=2-4\r\nConnection: close\r\n\r\n").unwrap();
    let mut result = Vec::new();
    connection.read_to_end(&mut result).unwrap();
    let separator = result.windows(4).position(|v| v == b"\r\n\r\n").unwrap();
    let headers = String::from_utf8_lossy(&result[..separator]);
    assert!(headers.contains("206"));
    assert!(headers
        .to_lowercase()
        .contains("content-range: bytes 2-4/6"));
    assert_eq!(&result[separator + 4..], b"cde");
}

#[test]
fn plays_incoming_ranges_before_the_original_is_available_for_export() {
    let temp = Temp::new();
    let server = MediaServer::new(temp.0.clone()).unwrap();
    let store = server.store();
    let handle = store.begin("video", "revision", "video/mp4").unwrap();
    let first_chunk = vec![b'a'; 64 * 1024];
    let total = first_chunk.len() as u64 + 3;
    store.begin_playback(&handle, total).unwrap();
    store.write(&handle, &first_chunk).unwrap();
    let url = server.url(&handle);
    let (authority, path) = url
        .strip_prefix("http://")
        .unwrap()
        .split_once('/')
        .unwrap();
    let mut connection = std::net::TcpStream::connect(authority).unwrap();
    connection
        .set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .unwrap();
    let last_available = first_chunk.len() - 1;
    write!(connection, "GET /{path} HTTP/1.1\r\nHost: {authority}\r\nRange: bytes=0-{last_available}\r\nConnection: close\r\n\r\n").unwrap();
    let mut response = Vec::new();
    connection.read_to_end(&mut response).unwrap();
    let separator = response
        .windows(4)
        .position(|bytes| bytes == b"\r\n\r\n")
        .unwrap();
    let headers = String::from_utf8_lossy(&response[..separator]).to_lowercase();
    assert!(headers.contains("206"));
    assert!(headers.contains(&format!("content-length: {}", first_chunk.len())));
    assert!(headers.contains(&format!("content-range: bytes 0-{last_available}/{total}")));
    assert_eq!(&response[separator + 4..], &first_chunk);
    assert!(store.info(&handle).is_err());

    store.write(&handle, b"def").unwrap();
    store.finish(&handle).unwrap();
    let mut actual = Vec::new();
    store
        .open(&handle, resolve_range(None, total).unwrap())
        .unwrap()
        .read_to_end(&mut actual)
        .unwrap();
    assert_eq!(&actual[..first_chunk.len()], &first_chunk);
    assert_eq!(&actual[first_chunk.len()..], b"def");
}
