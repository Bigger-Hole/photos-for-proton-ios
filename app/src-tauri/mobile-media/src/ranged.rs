use super::{invalid, locked, ByteRange, MediaInfo, CHUNK};
use std::{
    collections::BTreeMap,
    io::{self, Read},
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use zeroize::Zeroizing;

// WebKit probes and reopens the beginning of the file. Share those chunks
// between requests without keeping the rest of the video in native memory.
const STARTUP_END: u64 = 4 * CHUNK as u64;
type Chunk = Arc<Zeroizing<Vec<u8>>>;

#[derive(Clone, Copy)]
pub struct RangeJob {
    pub id: u64,
    pub offset: u64,
    pub length: usize,
}

struct Pending {
    job: RangeJob,
    taken: bool,
    bytes: Option<Zeroizing<Vec<u8>>>,
}

#[derive(Default)]
struct State {
    closed: bool,
    next: u64,
    pending: BTreeMap<u64, Pending>,
    startup: BTreeMap<u64, Chunk>,
}

pub struct RangedFile {
    pub(crate) info: MediaInfo,
    state: Mutex<State>,
    available: Condvar,
}

impl RangedFile {
    pub(crate) fn new(info: MediaInfo) -> Self {
        Self {
            info,
            state: Mutex::default(),
            available: Condvar::new(),
        }
    }

    pub fn next(&self) -> io::Result<Option<RangeJob>> {
        let (mut state, _) = self
            .available
            .wait_timeout_while(locked(&self.state)?, Duration::from_secs(2), |state| {
                !state.closed && !state.pending.values().any(|job| !job.taken)
            })
            .map_err(|_| invalid("Media unavailable"))?;
        if state.closed {
            return Err(invalid("Media unavailable"));
        }
        Ok(state
            .pending
            .values_mut()
            .rev()
            .find(|job| !job.taken)
            .map(|pending| {
                pending.taken = true;
                pending.job
            }))
    }

    pub fn reply(&self, id: u64, bytes: Zeroizing<Vec<u8>>) -> io::Result<()> {
        let mut state = locked(&self.state)?;
        if let Some(pending) = state.pending.get_mut(&id) {
            if !pending.taken || pending.bytes.is_some() || pending.job.length != bytes.len() {
                return Err(invalid("Invalid range reply"));
            }
            pending.bytes = Some(bytes);
            self.available.notify_all();
        }
        Ok(())
    }

    pub(crate) fn close(&self) -> io::Result<()> {
        let mut state = locked(&self.state)?;
        state.closed = true;
        state.pending.clear();
        state.startup.clear();
        self.available.notify_all();
        Ok(())
    }

    fn chunk(&self, offset: u64, length: usize) -> io::Result<Chunk> {
        let mut state = locked(&self.state)?;
        if state.closed {
            return Err(invalid("Media unavailable"));
        }
        if let Some(bytes) = state.startup.get(&offset) {
            return Ok(Arc::clone(bytes));
        }
        if state.pending.len() >= 8 {
            return Err(invalid("Media unavailable"));
        }
        state.next += 1;
        let id = state.next;
        state.pending.insert(
            id,
            Pending {
                job: RangeJob { id, offset, length },
                taken: false,
                bytes: None,
            },
        );
        self.available.notify_all();
        let (mut state, _) = self
            .available
            .wait_timeout_while(state, Duration::from_secs(35), |state| {
                !state.closed
                    && state
                        .pending
                        .get(&id)
                        .is_some_and(|pending| pending.bytes.is_none())
            })
            .map_err(|_| invalid("Media unavailable"))?;
        let bytes = state
            .pending
            .remove(&id)
            .and_then(|pending| pending.bytes)
            .ok_or_else(|| invalid("Video range unavailable"))?;
        let bytes = Arc::new(bytes);
        if offset < STARTUP_END {
            state.startup.insert(offset, Arc::clone(&bytes));
        }
        Ok(bytes)
    }
}

pub(crate) struct RangedReader {
    file: Arc<RangedFile>,
    position: u64,
    end: u64,
    index: usize,
    bytes: Chunk,
}

impl RangedReader {
    pub(crate) fn new(file: Arc<RangedFile>, range: ByteRange) -> Self {
        Self {
            file,
            position: range.start,
            end: range.end,
            index: 0,
            bytes: Arc::new(Zeroizing::new(Vec::new())),
        }
    }
}

impl Read for RangedReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() || self.position == self.end {
            return Ok(0);
        }
        if self.index == self.bytes.len() {
            let (offset, limit) = if self.position < STARTUP_END {
                (
                    self.position / CHUNK as u64 * CHUNK as u64,
                    self.file.info.size,
                )
            } else {
                (self.position, self.end)
            };
            let length = (limit - offset).min(CHUNK as u64) as usize;
            self.bytes = self.file.chunk(offset, length)?;
            self.index = (self.position - offset) as usize;
        }
        let state = locked(&self.file.state)?;
        if state.closed {
            return Err(invalid("Media unavailable"));
        }
        let count = out
            .len()
            .min(self.bytes.len() - self.index)
            .min((self.end - self.position) as usize);
        out[..count].copy_from_slice(&self.bytes[self.index..self.index + count]);
        self.index += count;
        self.position += count as u64;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_probes_reuse_bytes_without_rounding_later_seeks() -> io::Result<()> {
        let file = Arc::new(RangedFile::new(MediaInfo {
            size: STARTUP_END + CHUNK as u64,
            mime: "video/mp4".into(),
        }));
        std::thread::scope(|scope| {
            let request = |start, end| {
                let file = Arc::clone(&file);
                scope.spawn(move || {
                    let mut result = Vec::new();
                    RangedReader::new(
                        file,
                        ByteRange {
                            start,
                            end,
                            partial: true,
                        },
                    )
                    .read_to_end(&mut result)?;
                    Ok::<_, io::Error>(result)
                })
            };

            let probe = request(0, 2);
            let job = file.next()?.expect("startup range");
            file.reply(job.id, Zeroizing::new(vec![3; job.length]))?;
            assert_eq!((job.offset, job.length), (0, CHUNK));
            assert_eq!(probe.join().unwrap()?, vec![3, 3]);

            let reopened = request(1, 4);
            if let Some(duplicate) = file.next()? {
                file.reply(duplicate.id, Zeroizing::new(vec![0; duplicate.length]))?;
                panic!("reopening the startup range requested the bytes again");
            }
            assert_eq!(reopened.join().unwrap()?, vec![3, 3, 3]);

            let offset = STARTUP_END + 37;
            let seek = request(offset, offset + 7);
            let job = file.next()?.expect("seek range");
            file.reply(job.id, Zeroizing::new(vec![9; job.length]))?;
            assert_eq!((job.offset, job.length), (offset, 7));
            assert_eq!(seek.join().unwrap()?, vec![9; 7]);
            file.close()?;
            assert!(locked(&file.state)?.startup.is_empty());
            Ok(())
        })
    }
}
