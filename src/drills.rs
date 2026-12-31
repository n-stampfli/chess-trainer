use super::*;
use chess::{color, Replay};

pub struct Safety {
    game: Arc<J>,
    depth: i64,
    rep: Arc<Replay>,
    mistakes: Vec<J>,
}

fn phase(i: usize) -> usize {
    if i < 20 { 0 } else if i < 60 { 1 } else { 2 }
}

fn safe(g: &J, rep: &Replay, i: usize, suffix: &str, mv: &J, hint: &str)
    -> J {
    let id = g["id"].s();
    obj!("key"=>format!("g{id}-{i}-{suffix}"),"source"=>if
        suffix=="c"{"game"}else{"engine"},"fen"=>rep[i].0.fen(),"last"=>(i>0).then(||rep[i-1].1.text()),"game_id"=>id,"ply"=>i,"color"=>color(rep[i].0.w),"move"=>mv,"hint"=>hint)
}

impl App {
    fn positions(&self, c: &Connection, q: &J) -> Db<Reply> {
        let kind = q["kind"].s();
        if !matches!(kind,"threat"|"safe") {
            return bad("kind must be threat or safe")
        }
        if ["n",
                            "seed"].iter().any(|k|
                    q.get(k).is_some_and(|x|
                            x.s().trim().parse::<i64>().is_err())) {
            return bad("n and seed must be numbers")
        }
        let Some((n, mut rng)) =
            n_seed(q, 20, 60) else { return bad("n must be 1..60") };
        let mut games = self.practice_games(c)?;
        let mut items = vec![];
        let count = games.len();
        let done =
            rows(c, "select game_id,depth from analyses",
                                [])?.into_iter().map(|r|
                        (r["game_id"].s().to_owned(),r["depth"].i())).collect::<HashMap<_,_>>();
        let get =
            |g: &J| -> Db<_>
                {
                    let id = g["id"].s();
                    let a =
                        if done.contains_key(id) {
                            games::analysis(c, id)?
                        } else { J::Null };
                    Ok(self.replay(g, &a["evals"]))
                };
        if kind == "threat" {
            let seen =
                rows(c,
                                    "select distinct item_key from drills_answers where kind='threat'",
                                    [])?.into_iter().map(|r|
                            r["item_key"].s().to_owned()).collect::<HashSet<_>>();
            rng.shuffle(&mut games);
            let mut by = [vec![], vec![], vec![]];
            for g in games.iter().take(n.max(8)) {
                if let Some(rep) = get(g)? {
                    for i in 3..rep.len() {
                        if (i % 2 == 1) == (g["color"].s() == "white") {
                            by[phase(i)].push((g, rep.clone(), i))
                        }
                    }
                }
            }
            for v in &mut by { rng.shuffle(v) }
            let mut k = 0;
            while items.len() < (n as f64 * 0.7) as usize &&
                    by.iter().any(|x| !x.is_empty()) {
                let v = &mut by[k % 3];
                k += 1;
                while let Some((g, rep, i)) = v.pop() {
                    let id = g["id"].s();
                    let key = format!("g{id}-{i}");
                    if seen.contains(&key) && rng.float() < 0.7 { continue }
                    let (p, m) = rep[i];
                    let next = p.apply(m);
                    if next.legal().is_empty() { continue }
                    items.push(obj!("key"=>key,"source"=>"game","fen"=>next.fen(),"last"=>m.text(),"last_san"=>p.san(m,&p.legal()),"game_id"=>id,"ply"=>i,"color"=>color(next.w),"phase"=>phase(i)));
                    break
                }
            }
        } else {
            let mut engine = vec![];
            let cap = (n as f64 * 0.4) as usize + 1;
            // Deeper analyses replace older ones. A cached list belongs
            // to that depth and to one immutable game record.
            let mut cache = self.safety.lock().unwrap_or_else(|e|e.into_inner());
            if cache.len()>300 { cache.clear(); }
            for (j, g) in games.iter().enumerate() {
                let id=g["id"].s();
                let Some(&depth)=done.get(id) else { continue };
                if cache.get(id).is_none_or(|s|s.depth!=depth || !Arc::ptr_eq(g,&s.game)) {
                    let a=games::analysis(c,id)?;
                    let e=&a["evals"];
                    let Some(rep)=self.replay(g,e) else { continue };
                    let review=games::review(e,&g["sans"],g["color"].s());
                    let mistakes=review["moves"].arr().iter().filter(|m| {
                        let i=m["ply"].i() as usize;
                        matches!(m["class"].s(),"mistake"|"blunder")
                            && !m["best"].s().is_empty() && m["best"]!=m["played"]
                            && rep[i].1.text()==m["played"].s()
                    }).cloned().collect();
                    cache.insert(id.into(), Safety { game:g.clone(), depth, rep, mistakes });
                }
                let hit=&cache[id];
                engine.extend(hit.mistakes.iter().map(|m|(j,hit.rep.clone(),m.clone())));
            }
            drop(cache);
            rng.shuffle(&mut engine);
            for (j, rep, m) in engine.into_iter().take(cap) {
                let best = rng.float() < 0.5;
                let mut a =
                    safe(&games[j], &rep, m["ply"].i() as usize,
                        if best { "b" } else { "p" },
                        &m[if best { "best" } else { "played" }],
                        if best { "safe" } else { "unsafe" });
                for k in ["best", "played", "loss", "class"] {
                    a.set(k, &m[k])
                }
                items.push(a)
            }
            rng.shuffle(&mut games);
            let mut cand = vec![];
            for g in games.iter().take(6.max(n / 2)) {
                if let Some(rep) = get(g)? {
                    for i in 3..rep.len() {
                        if (i % 2 == 0) == (g["color"].s() == "white") {
                            cand.push((g, rep.clone(), i))
                        }
                    }
                }
            }
            rng.shuffle(&mut cand);
            for (g, rep, i) in cand.into_iter().take(cap) {
                items.push(safe(g, &rep, i, "c", &rep[i].1.text().into(),
                        "check"))
            }
        }
        let mut pool =
            self.bank.iter().filter(|p|
                        p["rating"].i() <= 1100 &&
                            p["moves"].arr().len() >= 2).collect::<Vec<_>>();
        pool.sort_by_key(|x| x["id"].s());
        rng.shuffle(&mut pool);
        for x in pool {
            if items.len() >= n { break }
            let id = x["id"].s();
            let u = x["moves"][0].s();
            let Ok(p) = Pos::parse(x["fen"].s()) else { continue };
            let Some(m) = p.get(u) else { continue };
            let pos = p.apply(m);
            let key = format!("p{id}");
            if kind == "threat" {
                items.push(obj!("key"=>key,"source"=>"puzzle","fen"=>pos.fen(),"last"=>u,"last_san"=>p.san(m,&p.legal()),"puzzle_id"=>id,"color"=>color(pos.w),"phase"=>J::Null))
            } else {
                let solution = x["moves"][1].s();
                if pos.get(solution).is_some() {
                    items.push(obj!("key"=>key,"source"=>"puzzle","fen"=>pos.fen(),"last"=>u,"puzzle_id"=>id,"color"=>color(pos.w),"move"=>solution,"hint"=>"puzzle","solution"=>solution))
                }
            }
        }
        rng.shuffle(&mut items);
        items.truncate(n);
        ok(obj!("items"=>items,"kind"=>kind,"games"=>count,"analysed"=>done.len()))
    }
    pub fn drills(&self, c: &Connection, k: &str, q: &J, b: &J, post: bool)
        -> Db<Reply> {
        match k {
            "positions" => self.positions(c, q),
            "answer" if post => {
                if !matches!(b,J::Dict(_)) { return bad("bad body") }
                let (kind, key, src) =
                    (b["kind"].s(), b["item_key"].s(), b["source"].s());
                if !matches!(kind,"threat"|"safe") { return bad("bad kind") }
                let suffix = key.rsplit_once('-').map_or("", |x| x.1);
                let suffixed = matches!(suffix,"p"|"b"|"c"|"s"|"u");
                let puzzle = key.starts_with('p');
                let raw =
                    if suffixed && matches!(suffix,"s"|"u") == puzzle {
                        &key[..key.len() - 2]
                    } else { key };
                let id =
                    if puzzle {
                        raw.strip_prefix('p')
                    } else {
                        raw.strip_prefix('g').and_then(split_index).map(|x| x.0)
                    };
                let Some(id) =
                    id.filter(|s|
                            valid_id(s, 64)) else { return bad("bad item_key") };
                if !matches!(b["correct"],J::Bool(_)) {
                    return bad("correct must be true or false")
                }
                if !b["ms"].within(0, 3600000) { return bad("bad ms") }
                if !matches!(src,"game"|"engine"|"puzzle") {
                    return bad("bad source")
                }
                if puzzle != (src == "puzzle") {
                    return bad("item_key does not match source")
                }
                if (kind == "threat" && suffixed) ||
                        (kind == "safe" && !puzzle && !suffixed) {
                    return bad("item_key does not match kind")
                }
                let timeout = b["timed_out"].yes();
                if !matches!(b.get("timed_out"),None|Some(J::Bool(_))) ||
                        (timeout && b["correct"].yes()) {
                    return bad("bad timed_out")
                }
                for k in ["attempt_id", "session_id"] {
                    if !b[k].null() && !valid_id(b[k].s(), 64) {
                        return bad(&format!("bad {k}"))
                    }
                }
                if puzzle {
                    if !self.bank.iter().any(|p| p["id"].s() == id) {
                        return bad("unknown puzzle")
                    }
                } else if games::game(c, id)?.null() {
                    return bad("unknown game")
                }
                let prev =
                    one(c,
                            "select kind,item_key from drills_answers where attempt_id=?",
                            [&b["attempt_id"]])?;
                if prev.null() {
                    c.execute("insert into drills_answers(ts,kind,item_key,correct,ms,src,session_id,attempt_id,timed_out) values(?,?,?,?,?,?,?,?,?)",
                            params![now(),kind,key,b["correct"],b["ms"],src,b["session_id"],b["attempt_id"],timeout])?;
                    log(c, "drill_answer",
                        obj!("kind"=>kind,"item_key"=>key,"correct"=>&b["correct"],"ms"=>&b["ms"],"source"=>src,"timed_out"=>timeout))?
                } else if prev["kind"].s() != kind ||
                        prev["item_key"].s() != key {
                    return bad("attempt id already used for another answer")
                }
                ok(obj!("recorded"=>prev.null()))
            }
            "stats" => {
                let mut out = obj!();
                for kind in ["threat", "safe"] {
                    let mut sessions =
                        rows(c,
                                "select coalesce(nullif(session_id,''),'day-'||strftime('%Y%m%d',ts,'unixepoch')) session,ts,count(*) n,sum(correct) correct,sum(ms) ms,min(id) first_id from drills_answers where kind=? group by session order by first_id",
                                [kind])?;
                    let sum =
                        |k: &str| sessions.iter().map(|s| s[k].i()).sum::<i64>();
                    let (n, correct, ms) =
                        (sum("n"), sum("correct"), sum("ms"));
                    sessions.drain(..sessions.len().saturating_sub(30));
                    for s in &mut sessions {
                        *s =
                            obj!("session"=>&s["session"],"ts"=>&s["ts"],"n"=>&s["n"],"correct"=>&s["correct"],"accuracy"=>round3(s["correct"].f()/s["n"].f()),"mean_ms"=>(s["ms"].f()/s["n"].f()).round_ties_even()as
                                i64)
                    }
                    out.set(kind,
                        obj!("n"=>n,"correct"=>correct,"accuracy"=>(n>0).then(||round3(correct
                            as f64/n as
                            f64)),"mean_ms"=>(n>0).then(||(ms as f64/n as
                            f64).round_ties_even()as i64),"sessions"=>sessions))
                }
                ok(out)
            }
            "blunder-trend" => {
                let mut out = vec![];
                for g in self.practice_games(c)? {
                    let a = games::analysis(c, g["id"].s())?;
                    if a.null() { continue }
                    let r =
                        games::review(&a["evals"], &g["sans"], g["color"].s());
                    let counts = &r["counts"];
                    out.push(obj!("game_id"=>&g["id"],"ts"=>g["end_time"].i(),"date"=>g["date"].s(),"source"=>if
                            g["source"].s()=="bot"{"bot"}else{"chess.com"},"moves"=>r["moves"].arr().len(),"blunders"=>&counts["blunder"],"mistakes"=>&counts["mistake"],"inaccuracies"=>&counts["inaccuracy"],"result"=>&g["result"],"avg_loss"=>&r["avg_loss"]))
                }
                out.sort_by(|a, b|
                        a["ts"].i().cmp(&b["ts"].i()).then_with(||
                                a["game_id"].s().cmp(b["game_id"].s())));
                ok(obj!("games"=>out.clone(),"analysed"=>out.len(),"total"=>one(c,"select count(*) n from games",[])?["n"].i()))
            }
            _ => not_found(),
        }
    }
}
