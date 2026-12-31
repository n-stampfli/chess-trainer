use std::{
    env, io::{self, BufRead, Read, Write},
    sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering}},
    collections::{HashMap, HashSet},
};
use json::{Value as J, dumps, loads};
use py::{now, round1};
mod py;
mod json;
macro_rules! obj {
    ($($k:expr=>$v:expr),*$(,)?)=>{json::object([$(($k,J::from($v))),*])}
}
mod http;
mod wire;

fn setting(k: &str, d: &str) -> String {
    env::var(k).unwrap_or_else(|_| d.into())
}
fn configured_path(k: &str, default: &str) -> String {
    env::var(k).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| default.into())
}

fn engine_depth(s: &str) -> Option<i64> {
    let text = s.trim();
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    if digits.split('_').any(|group| group.is_empty() || !group.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    text.replace('_', "").parse().ok()
}

type Reply = (u16, J);

fn error(status: u16, msg: &str) -> Reply { (status, obj!("error"=>msg)) }

fn main() -> io::Result<()> {

    let db = open_db().unwrap_or_else(|e| {
        eprintln!("cannot initialize chess database: {e}");
        std::process::exit(1)
    });
    let app = Arc::new_cyclic(|a| App::new(events::writer(a.clone()), db));

    wire::serve(app)
}

fn valid_id(s: &str, n: usize) -> bool {
    !s.is_empty() && s.chars().count() <= n &&
        s.chars().all(|c| c.is_alphanumeric() || matches!(c,'_'|'-'))
}
use rusqlite::{Connection, params, Result as Db};
mod store;
use store::*;
mod puzzles;
mod import;
mod archive;
mod client;
mod games;

fn ok(x: impl Into<J>) -> Db<Reply> { Ok((200, x.into())) }

fn bad(x: &str) -> Db<Reply> { Ok(error(400, x)) }

fn parsed(s: &str) -> J { loads(s.as_bytes()).unwrap_or(J::Null) }

fn uci(s: &str) -> bool {
    matches!(s.as_bytes(),[b'a'..=b'h',b'1'..=b'8',b'a'..=b'h',b'1'..=b'8']|[b'a'..=b'h',b'1'..=b'8',b'a'..=b'h',b'1'..=b'8',b'q'|b'r'|b'b'|b'n'])
}
mod events;
mod export;
mod served;

struct App {
    writer: std::sync::mpsc::SyncSender<events::Job>,
    mixed: Mutex<mixed::Mixed>,
    replays: Replays,
    practice: Mutex<Vec<(String, Arc<J>)>>,
    safety: Mutex<HashMap<String, drills::Safety>>,
    theme_index: HashMap<String, Vec<usize>>,
    note_budget: Mutex<(std::time::Instant,usize)>,
    book: import::Book,
    user: String,
    depth: i64,
    refresh: Mutex<()>,
    count: usize,
    bank: Vec<J>,
    themes: Vec<J>,
    db: Mutex<Connection>,
    served: Mutex<served::Served>,
}

impl App {
    fn new(writer: std::sync::mpsc::SyncSender<events::Job>, db: Connection) -> Self {
        let bank = puzzles::load();
        let mut theme_index: HashMap<String,Vec<usize>> = HashMap::new();
        for (i,p) in bank.iter().enumerate() {
            theme_index.entry(p["theme"].s().into()).or_default().push(i);
        }
        let mut themes =
            loads(include_bytes!("themes.json")).unwrap().arr().to_vec();
        themes.push(parsed(include_str!("mygames.json")));
        Self {
            writer,
            mixed: Mutex::new(mixed::Mixed::new(&bank)),
            replays: Mutex::default(),
            practice: Mutex::default(),
            safety: Mutex::default(),
            theme_index,
            note_budget: Mutex::new((std::time::Instant::now(),4)),
            book: import::book(),
            user: setting("CHESS_COM_USER", ""),
            depth: engine_depth(&setting("ENGINE_DEPTH", "12")).expect("invalid ENGINE_DEPTH"),
            refresh: Mutex::new(()),
            count: bank.len(),
            bank,
            themes,
            db: Mutex::new(db),
            served: Mutex::default(),
        }
    }
    fn request(&self, path: &str, q: &J, body: Option<J>) -> Reply {
        if path != "/api/games/refresh" && let Some(b) = body {
            return self.enqueue(path, b)
        }
        self.dispatch(path, q, body, deadline())
    }
    fn dispatch(&self, path: &str, q: &J, body: Option<J>, end: std::time::Instant) -> Reply {
        if path == "/api/health" {
            return (200, obj!("ok"=>true,"puzzles"=>self.count))
        }
        let go =
            || -> Db<Reply>
                {
                    if path == "/api/games/refresh" && body.is_some() {
                        return self.refresh()
                    }
                    let mut lock = self.connection(end)?;
                    // List and detail GETs both populate the plan note cache.
                    let p = path.split('/').skip(2).collect::<Vec<_>>();
                    let game_notes = body.is_none() && matches!(p.as_slice(), ["games"] | ["games", _]);
                    let tx = if body.is_some() || game_notes {
                        lock.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?
                    } else {
                        lock.transaction()?
                    };
                    let db = &*tx;
                    let b = body.as_ref().unwrap_or(&J::Null);
                    let out =
                        match p.as_slice() {
                                ["log", rest @ ..] =>
                                    events::route(db, rest, b, body.is_some()),
                                ["internal-refresh-log"] if body.is_some() => {
                                    events::write(db, "games_refresh", b.clone())?;
                                    ok(J::Null)
                                }
                                ["autopuzzles", k] =>
                                    self.auto(db, k, q, b, body.is_some()),
                                ["mixed", k] => self.mixed(db, k, q, b, body.is_some()),
                                ["vision", k] => vision::route(db, k, b, body.is_some()),
                                ["play", k] => self.play(db, k, b, body.is_some()),
                                ["drills", k] => self.drills(db, k, q, b, body.is_some()),
                                ["plans", rest @ ..] =>
                                    self.plans(db, rest, q, b, body.is_some()),
                                ["openings", rest @ ..] =>
                                    self.openings(db, rest, q, b, body.is_some()),
                                ["games", ..] => self.games(db, &p, b, body.is_some()),
                                ["themes"] | ["progress"] | ["next"] | ["result"] |
                                    ["puzzle", _] | ["puzzles", _, "delete"] =>
                                    self.puzzles(db, &p, q, b, body.is_some()),
                                _ => Ok(error(404, "not found")),
                            }?;
                    if out.0 >= 400 { return Ok(out) }
                    // On a games GET only the disposable note cache writes.
                    // SQLite may already have rolled it back on a failed insert.
                    if game_notes && tx.is_autocommit() { return Ok(out) }
                    tx.commit()?;
                    if body.is_some() && let ["games", id, "analysis"] = p.as_slice() {
                        games::finish_analysis(&mut lock, id);
                    }
                    Ok(out)
                };
        go().unwrap_or_else(database_error)
    }
    fn mark(&self, key: String) {
        self.served.lock().unwrap().mark(key, now());
    }

    fn served(&self, key: &str) -> bool {
        self.served.lock().unwrap().contains(key, now())
    }
}
fn draw() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    std::collections::hash_map::RandomState::new().build_hasher().finish()
}

fn pick(n: usize) -> usize { ((draw() as u128 * n as u128) >> 64) as usize }
mod chess;
mod card_id;
mod random;
mod openings;
use chess::{Move, Pos};
use random::Rng;

fn not_found() -> Db<Reply> { Ok(error(404, "not found")) }
mod strategy;
mod plans;

fn round3(x: f64) -> f64 { format!("{x:.3}").parse().unwrap() }

fn n_seed(q: &J, default: i64, max: i64) -> Option<(usize, Rng)> {
    let n =
        match q.get("n") {
            None => default,
            Some(x) => x.s().trim().parse().ok()?,
        };
    if !(1..=max).contains(&n) { return None }
    let seed =
        match q.get("seed") {
            None => draw(),
            Some(x) => x.s().trim().parse::<i64>().ok()?.unsigned_abs(),
        };
    Some((n as usize, Rng::new(seed)))
}

fn split_index(s: &str) -> Option<(&str, usize)> {
    let (id, i) = s.rsplit_once('-')?;
    if i.len() > 3 || !i.bytes().all(|b| b.is_ascii_digit()) { return None }
    Some((id, i.parse().ok()?))
}

impl App {
    // Compare the exact stored bytes, so a changed row is parsed again.
    // Only keep the latest 300 games, in the order used for sampling.
    fn practice_games(&self, c: &Connection) -> Db<Vec<Arc<J>>> {
        let mut cache = self.practice.lock().unwrap_or_else(|e| e.into_inner());
        let mut query = c.prepare_cached("select json from games order by end_time desc,id limit 300")?;
        let mut rows = query.query([])?;
        let mut n = 0;
        let mut games = vec![];
        while let Some(row) = rows.next()? {
            let raw = row.get_ref(0)?.as_str().unwrap_or("");
            if cache.get(n).is_none_or(|(s,_)| s != raw) {
                let entry = (raw.to_owned(), Arc::new(parsed(raw)));
                if n == cache.len() { cache.push(entry); } else { cache[n] = entry; }
            }
            let g = &cache[n].1;
            if matches!(g["color"].s(),"white"|"black") && !g["sans"].arr().is_empty() {
                games.push(g.clone());
            }
            n += 1;
        }
        cache.truncate(n);
        Ok(games)
    }

    fn take_note(&self) -> bool {
        let mut budget = self.note_budget.lock().unwrap();
        if budget.0.elapsed().as_secs() >= 1 { *budget=(std::time::Instant::now(),4); }
        if budget.1 == 0 { return false; }
        budget.1 -= 1;
        true
    }
}
mod drills;
type Replays = Mutex<HashMap<(String, bool), Option<Arc<chess::Replay>>>>;

impl App {
    fn replay(&self, g: &J, e: &J) -> Option<Arc<chess::Replay>> {
        let mut cache =
            self.replays.lock().unwrap_or_else(|e| e.into_inner());
        if cache.len() > 400 { cache.clear() }
        cache.entry((g["id"].s().into(),
                        !e.null())).or_insert_with(||
                    chess::replay(g, e).map(Arc::new)).clone()
    }
}
mod play;
mod vision;
mod mixed;
mod auto;
