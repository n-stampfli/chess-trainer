use super::*;
use std::time::{Duration, Instant};
use std::sync::{MutexGuard, TryLockError};
use rusqlite::{ErrorCode, TransactionBehavior};

pub fn deadline() -> Instant { Instant::now() + Duration::from_secs(5) }

pub fn database_error(e: rusqlite::Error) -> Reply {
    if matches!(e.sqlite_error_code(), Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)) {
        return error(503, "database busy, please retry");
    }
    eprintln!("database: {e}");
    error(500, "database operation failed")
}

// SQLite invokes its busy callback on the thread using this connection.
// Share one deadline across the writer queue, the mutex, BEGIN and COMMIT.
thread_local! {
    static UNTIL: std::cell::Cell<Instant> = std::cell::Cell::new(Instant::now());
}

fn retry_busy(count: i32) -> bool {
    let left = UNTIL.get().saturating_duration_since(Instant::now());
    if left.is_zero() { return false }
    std::thread::sleep(left.min(Duration::from_millis((count+1).clamp(1,10) as u64)));
    true
}

impl App {
    pub fn connection(&self, end: Instant) -> Db<MutexGuard<'_, Connection>> {
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY), None));
            }
            match self.db.try_lock() {
                Ok(c) => { UNTIL.set(end); return Ok(c) }
                Err(TryLockError::Poisoned(e)) => { UNTIL.set(end); return Ok(e.into_inner()) }
                Err(TryLockError::WouldBlock) => std::thread::sleep(left.min(Duration::from_millis(1))),
            }
        }
    }
}


impl rusqlite::types::ToSql for J {
    fn to_sql(&self) -> Db<rusqlite::types::ToSqlOutput<'_>> {
        use rusqlite::types::ToSqlOutput as O;
        Ok(match self {
                J::Bool(b) => O::from(*b),
                J::Int(_) => O::from(self.i()),
                J::Float(x) => O::from(*x),
                J::Str(s) => O::from(s.as_str()),
                J::Null => O::from(rusqlite::types::Null),
                _ => O::from(dumps(self)),
            })
    }
}

pub fn open_db() -> Result<Connection, Box<dyn std::error::Error>> {
    let path = setting("CHESS_DB", "./data/chess.db");
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent)?
    }
    let mut c = Connection::open(path)?;
    UNTIL.set(Instant::now() + Duration::from_secs(30));
    c.busy_handler(Some(retry_busy))?;
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(include_str!("schema.sql"))?;
    for (table, col, ty) in
        [("attempts", "attempt_id", "TEXT"),
                ("attempts", "n_after", "INTEGER"),
                ("theme_stats", "rd", "REAL"),
                ("user_puzzles", "kind", "TEXT NOT NULL DEFAULT 'manual'")] {
        if !rows(&tx, &format!("PRAGMA table_info({table})"),
                                [])?.iter().any(|x| x["name"].s() == col) {
            tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {ty}"))?
        }
    }
    tx.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS attempts_attempt_id ON attempts(attempt_id) WHERE attempt_id IS NOT NULL;")?;
    tx.execute_batch(include_str!("parts.sql"))?;
    openings::seed(&tx)?;
    if let Err(e) = tx.execute(events::PRUNE, []) { eprintln!("event pruning failed: {e}"); }
    tx.commit()?;
    Ok(c)
}

pub fn rows(c: &Connection, sql: &str, args: impl rusqlite::Params)
    -> Db<Vec<J>> {
    let mut stmt = c.prepare_cached(sql)?;
    let n = stmt.column_count();
    stmt.query_map(args,
                |r|
                    {
                        let mut fields = Vec::with_capacity(n);
                        for i in 0..n {
                            use rusqlite::types::ValueRef::*;
                            let v =
                                match r.get_ref(i)? {
                                    Integer(x) => x.into(),
                                    Real(x) => x.into(),
                                    Text(x) => String::from_utf8_lossy(x).into_owned().into(),
                                    _ => J::Null,
                                };
                            fields.push((r.as_ref().column_name(i)?.into(), v))
                        }
                        Ok(J::Dict(fields))
                    })?.collect()
}

pub fn one(c: &Connection, sql: &str, args: impl rusqlite::Params) -> Db<J> {
    Ok(rows(c, sql, args)?.into_iter().next().unwrap_or(J::Null))
}

pub fn log(c: &Connection, k: &str, data: J) -> Db<()> {
    if let Err(e) = events::write(c, k, data) {
        eprintln!("event log write failed: {e}");
        // A statement failure is optional. If SQLite rolled back the
        // transaction, further writes would commit on their own.
        if c.is_autocommit() { return Err(e) }
    }
    Ok(())
}
