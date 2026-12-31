// Encode one row at a time. Retain the exact byte count for HEAD and
// keep-alive, without keeping a database cursor open during a slow send.
use super::*;
use std::{
    fs::{File, OpenOptions},
    io::{BufWriter, Seek},
    sync::Condvar,
    time::Duration,
};

static ACTIVE: Mutex<usize> = Mutex::new(0);
static AVAILABLE: Condvar = Condvar::new();
struct Slot;

impl Slot {
    fn acquire(timeout: Duration) -> Option<Self> {
        let (mut count, _) = AVAILABLE.wait_timeout_while(
            ACTIVE.lock().unwrap(), timeout, |n| *n >= 2
        ).unwrap();
        if *count >= 2 { return None }
        *count += 1;
        Some(Self)
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        *ACTIVE.lock().unwrap() -= 1;
        AVAILABLE.notify_one();
    }
}

pub struct Export {
    _slot: Option<Slot>,
    memory: Vec<u8>,
    file: Option<BufWriter<File>>,
    pub length: u64,
}

fn scratch() -> io::Result<File> {
    static ID: AtomicUsize = AtomicUsize::new(0);
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    for _ in 0..32 {
        let id = ID.fetch_add(1, Ordering::Relaxed);
        let path = env::temp_dir().join(format!("chess-export-{}-{id}", std::process::id()));
        let file = match options.open(&path) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            result => result?,
        };
        std::fs::remove_file(path)?;
        return Ok(file)
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

impl Export {
    fn append(&mut self, s: &str) -> io::Result<()> {
        self.length += s.len() as u64;
        if self.file.is_none() && self.length > 1 << 20 {
            let mut f = BufWriter::new(scratch()?);
            f.write_all(&self.memory)?;
            self.memory = Vec::new();
            self.file = Some(f);
        }
        if let Some(f) = &mut self.file {
            f.write_all(s.as_bytes())
        } else {
            self.memory.extend_from_slice(s.as_bytes());
            Ok(())
        }
    }

    pub fn send(&mut self, out: &mut impl Write) -> io::Result<()> {
        if let Some(f) = &mut self.file {
            io::copy(f.get_mut(), out)?;
            Ok(())
        } else {
            out.write_all(&self.memory)
        }
    }

    fn finish(&mut self) -> io::Result<()> {
        if let Some(f) = &mut self.file {
            f.flush()?;
            f.get_mut().rewind()?;
        }
        Ok(())
    }

    fn encode(&mut self, app: &App, since: i64, kind: &str, limit: i64)
        -> Result<(), Box<dyn std::error::Error>> {
        // Capture one consistent snapshot before allowing pruning or new
        // inserts. Spool the raw JSON too, so peak RAM does not scale with it.
        let mut raw = Export { _slot: None, memory: Vec::new(), file: None, length: 0 };
        let mut index = Vec::new();
        {
            let db = app.connection(deadline())?;
            let mut stmt = db.prepare_cached(
                "select id,ts,kind,data from log_events where id>? and (?='' or kind=?) order by id limit ?"
            )?;
            let mut rows = stmt.query(params![since,kind,kind,limit])?;
            while let Some(row) = rows.next()? {
                let data = row.get_ref(3)?.as_str()?;
                index.push((row.get::<_,i64>(0)?, row.get::<_,f64>(1)?,
                            row.get::<_,String>(2)?, data.len()));
                raw.append(data)?;
            }
        }
        raw.finish()?;
        let mut input: Box<dyn Read + '_> = match &mut raw.file {
            Some(f) => Box::new(io::BufReader::new(f.get_mut())),
            None => Box::new(raw.memory.as_slice()),
        };
        let mut bytes = vec![];
        self.append("{\"events\": [")?;
        let mut count = 0;
        let mut next = since;
        for (id, ts, kind, size) in index {
            next = id;
            bytes.resize(size, 0);
            input.read_exact(&mut bytes)?;
            let event = obj!("id"=>id, "ts"=>ts, "kind"=>kind,
                "data"=>loads(&bytes).unwrap_or(J::Null));
            if count > 0 { self.append(", ")? }
            self.append(&dumps(&event))?;
            count += 1;
        }
        self.append(&format!("], \"count\": {count}, \"next\": {next}}}"))?;
        self.finish()?;
        Ok(())
    }
}

pub fn build(app: &App, q: &J) -> Result<Export, Reply> {
    let (since, kind, limit) = events::query(q)?;
    // A normal event is capped at 16,000 bytes. Small page requests can
    // still run while two slow downloads are consuming the large slots.
    let slot = if limit > 64 {
        Some(Slot::acquire(Duration::from_secs(20)).ok_or_else(|| error(503, "log export busy"))?)
    } else { None };
    let mut out = Export { _slot: slot, memory: Vec::new(), file: None, length: 0 };
    out.encode(app, since, kind, limit).map_err(|e| match e.downcast::<rusqlite::Error>() {
        Ok(db) => database_error(*db),
        Err(e) => {
            eprintln!("log export: {e}");
            error(500, "log export failed")
        }
    })?;
    Ok(out)
}

#[test]
fn two_slots_and_timeout() {
    let first = Slot::acquire(Duration::ZERO).unwrap();
    let _second = Slot::acquire(Duration::ZERO).unwrap();
    let start = std::time::Instant::now();
    assert!(Slot::acquire(Duration::from_millis(20)).is_none());
    assert!(start.elapsed() >= Duration::from_millis(20));
    drop(first);
    assert!(Slot::acquire(Duration::ZERO).is_some());
}
