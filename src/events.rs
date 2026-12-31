use super::*;
use std::sync::mpsc::{sync_channel, SyncSender, Sender};
pub const PRUNE: &str =
    "delete from log_events where id <= (select max(id) from log_events)-200000";
// The queue holds the action as well as its event. Acknowledgement follows
// commit, so even a stop between two requests cannot lose a queued event.

pub struct Job {
    end: std::time::Instant,
    path: String,
    body: J,
    reply: Sender<Reply>,
}

pub fn writer(app: std::sync::Weak<App>) -> SyncSender<Job> {
    let (send, recv) = sync_channel::<Job>(96);
    std::thread::Builder::new().name("event-writer".into()).stack_size(4194304).spawn(move
                ||
                {
                    while let Ok(job) = recv.recv() {
                        let Some(a) = app.upgrade() else { break };
                        let out =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(||
                                            a.dispatch(&job.path, &J::Null,
                                                Some(job.body), job.end))).unwrap_or_else(|_|
                                    error(500, "write failed"));
                        let _ = job.reply.send(out);
                    }
                }).unwrap();
    send
}

impl App {
    pub fn enqueue(&self, path: &str, body: J) -> Reply {
        let (reply, rx) = std::sync::mpsc::channel();
        if self.writer.try_send(Job {
                        end: deadline(),
                        path: path.into(),
                        body,
                        reply,
                    }).is_err() {
            return error(503, "writer busy")
        }
        rx.recv().unwrap_or_else(|_| error(503, "writer unavailable"))
    }
}

fn kind(k: &str) -> bool {
    !k.is_empty() && k.len() <= 40 && k.as_bytes()[0].is_ascii_lowercase() &&
        k.bytes().all(|x|
                x.is_ascii_lowercase() || x.is_ascii_digit() || x == b'_')
}

fn number(q: &J, k: &str, d: i64, min: i64, max: i64) -> Option<i64> {
    let Some(v) = q.get(k) else { return Some(d) };
    let s = v.s();
    if s.len() > 12 || !s.bytes().all(|x| x.is_ascii_digit()) { return None }
    s.parse().ok().filter(|x| (min..=max).contains(x))
}

pub fn query(q: &J) -> Result<(i64, &str, i64), Reply> {
    let k = q["kind"].s();
    let since = number(q, "since", 0, 0, 1_000_000_000_000);
    let limit = number(q, "limit", 1000, 1, 5000);
    if let (Some(start), Some(n)) = (since, limit)
        && (k.is_empty() || kind(k)) && !q["duplicate"].yes() {
        return Ok((start, k, n))
    }
    Err(error(400, "bad since / limit (1-5000) / kind"))
}

pub fn route(c: &Connection, path: &[&str], b: &J, post: bool)
    -> Db<Reply> {
    match path {
        ["event"] if post => {
            let k = b["kind"].s();
            if !kind(k) || !matches!(b["data"],J::Null|J::Dict(_)) {
                return bad("bad event")
            }
            if !matches!(k,"autoanalysis_done"|"autoanalysis_error") &&
                    !k.starts_with("client_") {
                return bad("this kind is written by the server")
            }
            write(c, k,
                    if b["data"].null() { obj!() } else { b["data"].clone() })?;
            ok(obj!("ok"=>true))
        }
        ["summary"] => {
            let mut kinds = obj!();
            let mut total = 0;
            for r in
                rows(c,
                        "select kind,count(*) n from log_events group by kind order by kind",
                        [])? {
                kinds.set(r["kind"].s(), &r["n"]);
                total += r["n"].i()
            }
            let mut days = vec![];
            let mut last = String::new();
            let mut counts = obj!();
            let mut sum = 0;
            for r in
                rows(c,
                        "select date(ts,'unixepoch','localtime') d,kind,count(*) n from log_events group by d,kind order by d desc",
                        [])? {
                let d = r["d"].s();
                if d != last {
                    if !last.is_empty() {
                        days.push(obj!("day"=>last.as_str(),"total"=>sum,"kinds"=>counts));
                        counts = obj!();
                        sum = 0;
                    }
                    last = d.into()
                }
                counts.set(r["kind"].s(), &r["n"]);
                sum += r["n"].i()
            }
            if !last.is_empty() {
                days.push(obj!("day"=>last,"total"=>sum,"kinds"=>counts))
            }
            days.truncate(60);
            let s =
                one(c,
                        "select min(ts) a,max(ts) b,max(id) last from log_events",
                        [])?;
            ok(obj!("total"=>total,"by_kind"=>kinds,"by_day"=>days,"first_ts"=>&s["a"],"last_ts"=>&s["b"],"last_id"=>s["last"].i()))
        }
        _ => not_found(),
    }
}

pub fn write(c: &Connection, k: &str, data: J) -> Db<()> {
    let mut text = json::compact(&data);
    if text.len() > 16000 {
        text =
            dumps(&obj!("_truncated"=>true,"_bytes"=>text.len(),"preview"=>&text[..500]))
    }
    c.execute("insert into log_events(ts,kind,data) values(?,?,?)",
            params![now(),k,text])?;
    // The single writer counts successful inserts since this startup,
    // independently of gaps in the existing AUTOINCREMENT sequence.
    thread_local! { static INSERTS: std::cell::Cell<usize> = const {std::cell::Cell::new(0)}; }
    INSERTS.set((INSERTS.get()+1)%500);
    if INSERTS.get()==0 && let Err(e) = c.execute(PRUNE, []) {
        eprintln!("event pruning failed: {e}");
        if c.is_autocommit() { return Err(e) }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_database_then_recovery() {
        let c=Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA page_size=512; CREATE TABLE log_events(id INTEGER PRIMARY KEY,ts REAL,kind TEXT,data TEXT); PRAGMA max_page_count=2;").unwrap();
        let failure=write(&c,"client_big",obj!("x"=>"x".repeat(4000))).unwrap_err();
        assert_eq!(failure.sqlite_error_code(),Some(rusqlite::ErrorCode::DiskFull));
        c.execute_batch("PRAGMA max_page_count=100;").unwrap();
        write(&c,"client_next",obj!()).unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM log_events",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }

    #[test]
    fn pruning_and_size_marker() {
        let c=Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE log_events(id INTEGER PRIMARY KEY,ts REAL,kind TEXT,data TEXT);
            INSERT INTO log_events VALUES(1,0,'old','{}'),(200001,1,'new','{}');").unwrap();
        for _ in 0..499 { write(&c,"client_test",obj!()).unwrap(); }
        write(&c,"client_big",obj!("x"=>"é".repeat(4000))).unwrap();
        assert_eq!(one(&c,"select min(id) m from log_events",[]).unwrap()["m"].i(),200001);
        let last=one(&c,"select data from log_events order by id desc limit 1",[]).unwrap();
        assert!(parsed(last["data"].s())["_truncated"].yes());
    }
}
