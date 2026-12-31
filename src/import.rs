use super::*;

pub fn clean(s: &str) -> &str {
    s.trim_end_matches(['+', '#', '!', '?'])
}

fn san(s: &str) -> bool {
    let mut b = s.as_bytes();
    if matches!(b.last(),Some(b'+'|b'#')) { b = &b[..b.len() - 1] }
    if matches!(b,b"O-O"|b"O-O-O") { return true }
    let piece = matches!(b.first(),Some(b'K'|b'Q'|b'R'|b'B'|b'N'));
    if piece {
        b = &b[1..]
    } else if matches!(b,[..,b'=',b'Q'|b'R'|b'B'|b'N']) {
        b = &b[..b.len() - 2]
    }
    let [mut_head @ .., b'a'..=b'h', b'1'..=b'8'] = b else { return false };
    if !piece { return matches!(mut_head,[]|[b'a'..=b'h',b'x']) }
    matches!(mut_head.strip_suffix(b"x").unwrap_or(mut_head),[]|[b'a'..=b'h']|[b'1'..=b'8']|[b'a'..=b'h',b'1'..=b'8'])
}

fn tokens(s: &str) -> Vec<&str> {
    s.split_whitespace().filter_map(|x|
                {
                    if matches!(x,"1-0"|"0-1"|"1/2-1/2"|"*") { return None }
                    let rest =
                        x.trim_start_matches(|c: char| c.is_ascii_digit());
                    let x =
                        if rest != x {
                            rest.strip_prefix("...").or_else(||
                                        rest.strip_prefix('.')).unwrap_or(x)
                        } else { x };
                    let x = x.trim_end_matches(['!', '?']);
                    (!x.is_empty()).then_some(x)
                }).collect()
}

fn normalize(raw: &J, user: &str) -> Result<Option<J>, ()> {
    if !matches!(raw,J::Dict(_)) { return Err(()) }
    if raw["rules"].s() != "chess" || !matches!(raw["pgn"],J::Str(_)|J::Wide(_)) {
        return Ok(None)
    }
    let (w, b) = (&raw["white"], &raw["black"]);
    let (color, mine, theirs) =
        if w["username"].s().to_lowercase() == user {
            ("white", w, b)
        } else if b["username"].s().to_lowercase() == user {
            ("black", b, w)
        } else {
            if [w, b].iter().any(|x| !matches!(x,J::Null|J::Dict(_))) {
                return Err(())
            }
            return Ok(None)
        };
    let mut headers = HashMap::new();
    let mut body = String::new();
    let mut brace = false;
    let mut depth = 0;
    for l in raw["pgn"].s().lines() {
        if let Some(tag) =
                    l.trim().strip_prefix('[').and_then(|x|
                            x.strip_suffix("\"]")) &&
                let Some((k, v)) = tag.split_once('"') {
            headers.insert(k.trim(), v);
            continue
        }
        let mut chars = l.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '}' if brace => brace = false,
                _ if brace => continue,
                '{' => brace = true,
                ';' => break,
                '(' => depth += 1,
                ')' if depth > 0 => depth -= 1,
                _ if depth > 0 => continue,
                '$' if chars.peek().is_some_and(char::is_ascii_digit) => {
                    while chars.peek().is_some_and(char::is_ascii_digit) {
                        chars.next();
                    }
                }
                _ => { body.push(ch); continue }
            }
            body.push(' ')
        }
        body.push(' ')
    }
    let h = |k: &str| headers.get(k).copied().unwrap_or("");
    let sans = tokens(&body);
    if h("SetUp") == "1" || !h("FEN").is_empty() || sans.is_empty() ||
            !sans.iter().all(|m| san(m)) {
        return Ok(None)
    }
    let prefix = "https://www.chess.com/";
    let mut url = raw["url"].s();
    if !url.starts_with(prefix) { url = h("Link") }
    let id = url.trim_end_matches('/').rsplit('/').next().unwrap();
    if !url.starts_with(prefix) || !valid_id(id, 64) { return Ok(None) }
    let (mr, tr) = (mine["result"].s(), theirs["result"].s());
    let (result, reason) =
        if mr == "win" {
            ("win", tr)
        } else if tr == "win" {
            ("loss", mr)
        } else { ("draw", if mr.is_empty() { tr } else { mr }) };
    let end =
        match &raw["end_time"] {
            J::Null => 0,
            J::Str(s) if s.is_empty() => 0,
            J::Str(s) => s.trim().parse().map_err(|_| ())?,
            J::Float(x) if x.is_finite() => *x as i64,
            x => x.integer().ok_or(())?,
        };
    Ok(Some(obj!("id"=>id,"url"=>url,"end_time"=>end,"date"=>if
                h("UTCDate").is_empty(){h("Date")}else{h("UTCDate")},"color"=>color,"opponent"=>theirs.get("username").cloned().unwrap_or_else(|| "?".into()),"my_rating"=>&mine["rating"],"opp_rating"=>&theirs["rating"],"result"=>result,"reason"=>reason,"time_control"=>raw["time_control"].s(),"time_class"=>raw["time_class"].s(),"rated"=>raw["rated"].yes(),"sans"=>sans)))
}
pub type Book = HashMap<String, (J, std::collections::BTreeSet<String>)>;

pub fn book() -> Book {
    let mut book = Book::new();
    for letter in "abcde".chars() {
        let Ok(file) =
            std::fs::read_to_string(format!("{}/{letter}.tsv",configured_path("CHESS_OPENINGS","openings"))) else {
                continue
            };
        for l in file.lines().skip(1) {
            let f = l.split('\t').collect::<Vec<_>>();
            if f.len() < 3 { continue }
            let mut key = String::new();
            let moves = tokens(f[2]);
            for m in &moves {
                book.entry(key.clone()).or_insert_with(||
                                (J::Null, Default::default())).1.insert(clean(m).into());
                key.push(' ');
                key.push_str(clean(m))
            }
            book.entry(key).or_insert_with(|| (J::Null, Default::default())).0
                = obj!("eco"=>f[0],"name"=>f[1],"plies"=>moves.len())
        }
    }
    book
}

pub fn lookup(book: &Book, g: &J) -> (J, J) {
    let mut key = String::new();
    let mut hit = J::Null;
    for (i, m) in g["sans"].arr().iter().enumerate() {
        let old = book.get(&key);
        key.push(' ');
        key.push_str(clean(m.s()));
        if let Some((name, _)) = book.get(&key) {
            if i < 40 && !name.null() { hit = name.clone() }
        } else {
            return (hit,
                    obj!("ply"=>i+1,"move_number"=>i/2+1,"san"=>m,"by"=>if
                        (i%2==0)==(g["color"].s()=="white"){"you"}else{"opponent"},"book"=>old.into_iter().flat_map(|x|x.1.iter()).take(4).cloned().collect::<Vec<_>>()))
        }
    }
    (hit, J::Null)
}

pub fn meta(c: &Connection, k: &str) -> Db<f64> {
    Ok(one(c, "select v from meta where k=?",
                                [k])?["v"].s().parse().unwrap_or(0.))
}

pub fn left(c: &Connection) -> Db<i64> {
    Ok(((meta(c, "chesscom_backoff_until")? - now() + 0.999) as i64).max(0))
}

fn count(c: &Connection) -> Db<i64> {
    Ok(one(c, "select count(*) n from games", [])?["n"].i())
}

fn month_end(x: &str) -> Option<f64> {
    if !matches!(x.as_bytes(),[b'0'..=b'9',b'0'..=b'9',b'0'..=b'9',b'0'..=b'9',b'/',b'0'..=b'1',b'0'..=b'9'])
        {
        return None
    }
    let y = x[..4].parse::<i64>().ok()?;
    let m = x[5..].parse::<i64>().ok()?;
    (1..=12).contains(&m).then(||
            (py::days_from_civil(y + i64::from(m == 12), m % 12 + 1, 1) *
                        86400) as f64)
}

fn set(c: &Connection, k: &str, v: &str) -> Db<usize> {
    c.execute("insert into meta values(?,?) on conflict(k) do update set v=excluded.v",
        [k, v])
}

impl App {
    // Decode, normalize and serialize outside SQLite. A partial month may
    // contain committed games, but is never marked final until all succeed.
    fn store_batch(&self, url: &str, batch: &[(String, i64, String)],
                   archive: Option<(f64, &str)>) -> Db<()> {
        let mut c = self.connection(deadline())?;
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        {
            let mut save = tx.prepare_cached(
                "insert into games values(?,?,?,?) on conflict(id) do update set end_time=excluded.end_time,json=excluded.json")?;
            for (id, end, json) in batch {
                save.execute(params![id, end, url, json])?;
            }
        }
        if let Some((ts, body)) = archive {
            tx.execute("insert into archives values(?,?,?) on conflict(url) do update set fetched=excluded.fetched,body=excluded.body",
                params![url,ts,body])?;
        }
        tx.commit()
    }

    fn fetch(&self, url: &str, field: &str) -> Db<Result<archive::Document, Reply>> {
        let (status, wait, body) = match client::fetch(url) {
            Ok(x) => x,
            Err(e) if e.kind() == io::ErrorKind::FileTooLarge => {
                return Ok(Err(error(502, "chess.com response exceeds 64 MiB")))
            }
            Err(_) => (0, 0, Vec::new()),
        };
        if status == 200 {
            match archive::Document::parse(body, field) {
                Ok(data) => return Ok(Ok(data)),
                Err(json::Error::TooDeep) => return Ok(Err(error(400, "chess.com JSON nested too deeply"))),
                Err(json::Error::Invalid) => {}
            }
        }
        let mut lock = self.connection(deadline())?;
        let tx = lock.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let msg =
            match status {
                0 => "network error".into(),
                200 => "chess.com sent something that is not JSON".into(),
                429 => "rate limited".into(),
                _ => format!("chess.com answered {status}"),
            };
        let mut data = obj!("ok"=>false,"error"=>msg.as_str());
        let mut answer =
            obj!("error"=>format!("could not reach chess.com: {msg}"));
        if status == 429 || status >= 500 || status == 0 {
            let step = (meta(&tx, "chesscom_backoff_step")? as i64).max(0);
            let retry = wait.max(60 << step.min(20)).min(3600);
            set(&tx, "chesscom_backoff_step", &(step + 1).to_string())?;
            set(&tx, "chesscom_backoff_until",
                    &py::float_repr(now() + retry as f64))?;
            if status == 429 {
                data.set("retry_after", retry);
                answer.set("error", "chess.com asked us to slow down")
            }
            answer.set("retry_after", retry)
        }
        tx.commit()?;
        drop(lock);
        self.enqueue("/api/internal-refresh-log", data);
        Ok(Err((if status == 429 { 429 } else { 502 }, answer)))
    }
    pub fn refresh(&self) -> Db<Reply> {
        let _guard =
            match self.refresh.try_lock() {
                Ok(g) => g,
                Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
                _ => return Ok(error(409, "a refresh is already running")),
            };
        let before =
            {
                let c = self.connection(deadline())?;
                let retry = left(&c)?;
                if retry > 0 {
                    drop(c);
                    self.enqueue("/api/internal-refresh-log",
                        obj!("ok"=>false,"error"=>"rate limited","retry_after"=>retry));
                    return Ok((429,
                                obj!("error"=>"chess.com asked us to slow down","retry_after"=>retry)))
                }
                count(&c)?
            };
        let user = self.user.to_lowercase();
        if user.is_empty() {
            return bad("set CHESS_COM_USER to your chess.com user name, then start again")
        }
        if
                !user.bytes().all(|b|
                            b.is_ascii_alphanumeric() || b"_-".contains(&b)) {
            return bad("bad chess.com username")
        }
        let base = format!("https://api.chess.com/pub/player/{user}/games/");
        // Keep only the last three accepted URLs. Release the index buffer
        // before fetching any month.
        let mut urls = std::collections::VecDeque::new();
        {
            let data = match self.fetch(&format!("{base}archives"), "archives")? {
                Ok(x) => x,
                Err(e) => return Ok(e),
            };
            let Ok(mut entries) = data.items() else {
                return Ok(error(502, "invalid chess.com archive list"))
            };
            loop {
                let item = match entries.next() {
                    Ok(Some(x)) => x,
                    Ok(None) => break,
                    Err(e) => return Ok(e),
                };
                if let Some(end) = item.s().strip_prefix(&base).and_then(month_end) {
                    if urls.len() == 3 { urls.pop_front(); }
                    urls.push_back((item.s().to_owned(), end));
                }
            }
        }
        let (mut fetched, mut skipped) = (0, 0);
        for (i, (url, end)) in urls.iter().enumerate() {
            if i + 1 != urls.len() &&
                one(&*self.connection(deadline())?, "select fetched from archives where url=?", [url])?["fetched"].f() >= *end {
                continue
            }
            let ts = now();
            let month = match self.fetch(url, "games")? {
                Ok(x) => x,
                Err(e) => return Ok(e),
            };
            let Ok(mut games) = month.items() else {
                return Ok(error(502, "invalid chess.com games list"))
            };
            let mut batch = Vec::new();
            let mut bytes = 0;
            loop {
                let raw = match games.next() {
                    Ok(Some(x)) => x,
                    Ok(None) => break,
                    Err(e) => return Ok(e),
                };
                match normalize(&raw, &user) {
                    Ok(Some(g)) => {
                        let json = dumps(&g);
                        bytes += json.len();
                        batch.push((g["id"].s().to_owned(), g["end_time"].i(), json));
                        if batch.len() >= 1024 || bytes >= 512 << 10 {
                            self.store_batch(url, &batch, None)?;
                            batch.clear();
                            bytes = 0;
                        }
                    }
                    Err(_) => skipped += 1,
                    _ => (),
                }
            }
            self.store_batch(url, &batch, Some((ts, &month.body)))?;
            fetched += 1
        }
        let mut lock = self.connection(deadline())?;
        let tx = lock.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        set(&tx, "chesscom_backoff_step", "0")?;
        set(&tx, "chesscom_last_refresh", &py::float_repr(now()))?;
        let after = count(&tx)?;
        let out =
            obj!("months"=>fetched,"games"=>after,"added"=>after-before,"skipped"=>skipped);
        let mut data = obj!("ok"=>true);
        for (k, v) in out.fields() { data.set(k, v) }
        tx.commit()?;
        drop(lock);
        self.enqueue("/api/internal-refresh-log", data);
        ok(out)
    }
}
