use super::*;
use chess::value;
const KINDS: [&str; 3] =
    ["tactic", "quiet", "defend"];

fn parse(s: &str) -> Option<(&'static str, &str, Option<usize>)> {
    let (prefix, id) = s.split_once('-')?;
    match prefix {
        "t" | "qp" | "dp" if
            !id.is_empty() && id.len() <= 16 &&
                id.bytes().all(|b| b.is_ascii_alphanumeric()) =>
            Some((match prefix {
                        "t" => "tactic",
                        "qp" => "quiet",
                        _ => "defend",
                    }, id, None)),
        "qg" | "dg" => {
            let (id, i) = split_index(id)?;
            valid_id(id,
                    64).then_some((if prefix == "qg" {
                        "quiet"
                    } else { "defend" }, id, Some(i)))
        }
        _ => None,
    }
}

fn threats(mut p: Pos) -> bool {
    p.w = !p.w;
    p.ep = 64;
    p.legal().into_iter().any(|m|
            value(p.b[m.1]) > 0 &&
                (value(p.b[m.1]) > value(p.b[m.0]) ||
                        !p.apply(m).legal().iter().any(|x| x.1 == m.1)))
}

fn item(key: String, kind: &str, fen: String, side: &str,
    last: Option<String>, source: &str) -> J {
    obj!("key"=>key,"kind"=>kind,"fen"=>fen,"orientation"=>side,"last"=>last,"source"=>source)
}

pub struct Mixed {
    rng: Rng,
    sorted: Vec<usize>,
    recent: std::collections::VecDeque<String>,
    cache: HashMap<(String, bool), Vec<J>>,
}

impl Mixed {
    pub fn new(bank: &[J]) -> Self {
        let mut sorted =
            (0..bank.len()).filter(|&i|
                        {
                            let n = bank[i]["moves"].arr().len();
                            n >= 2 && n.is_multiple_of(2)
                        }).collect::<Vec<_>>();
        sorted.sort_by_key(|&i| (bank[i]["rating"].i(), bank[i]["id"].s()));
        let seed = draw();
        Self {
            rng: Rng::new(seed),
            sorted,
            recent: Default::default(),
            cache: HashMap::new(),
        }
    }
}

fn stats(c: &Connection) -> Db<J> {
    let s = one(c, "select * from mixed_rating", [])?;
    let mut kinds = obj!();
    for k in KINDS {
        let r = one(c, "select * from mixed_kind where kind=?", [k])?;
        let rec =
            one(c,
                    "select avg(score) a from (select score from mixed_attempts where kind=? order by id desc limit 20)",
                    [k])?;
        kinds.set(k,
            obj!("n"=>r["n"].i(),"right"=>r["right_n"].i(),"accuracy"=>(r["n"].i()>0).then(||round3(r["score_sum"].f()/r["n"].f())),"recent_accuracy"=>(!rec["a"].null()).then(||round3(rec["a"].f())),"avg_loss"=>(r["loss_n"].i()>0).then(||(r["loss_sum"].f()/r["loss_n"].f()).round_ties_even()as
                i64)))
    }
    let hist =
        rows(c,
                                "select n_after n,rating_after r from mixed_attempts order by id desc limit 80",
                                [])?.iter().rev().map(|x|
                    obj!("n"=>&x["n"],"rating"=>x["r"].f().round_ties_even()as
                        i64)).collect::<Vec<_>>();
    Ok(obj!("rating"=>s["rating"].f().round_ties_even()as
            i64,"attempts"=>&s["attempts"],"provisional"=>s["attempts"].i()<20,"kinds"=>kinds,"history"=>hist))
}

impl App {
    fn candidates(&self, g: &J, e: &J) -> Vec<J> {
        let mut out = vec![];
        let Some(rep) = self.replay(g, e) else { return out };
        let id = g["id"].s();
        let side = g["color"].s();
        for (i, &(p, m)) in rep.iter().enumerate().skip(8) {
            if p.w != (side == "white") || p.check() { continue }
            let (prefix, kind) =
                if threats(p) {
                    ("dg", "defend")
                } else {
                    let best = e[i]["best"].s();
                    if i + 1 >= e.arr().len() || !e[i]["mate"].null() ||
                                !e[i + 1]["mate"].null() || games::cp(&e[i]).abs() > 200 {
                        continue
                    }
                    let Some(b) = p.get(best) else { continue };
                    if p.san(b, &p.legal()).contains(['x', '+', '#']) ||
                            (m != b && games::cp(&e[i]) + games::cp(&e[i + 1]) >= 50) {
                        continue
                    }
                    ("qg", "quiet")
                };
            out.push(item(format!("{prefix}-{id}-{i}"), kind, p.fen(), side,
                    Some(rep[i - 1].1.text()), "game"))
        }
        out
    }
    fn next_mixed(&self, c: &Connection, q: &J) -> Db<Reply> {
        let mut skip = HashSet::new();
        if !q["exclude"].s().is_empty() {
            for (i, s) in q["exclude"].s().split(',').enumerate() {
                if i >= 30 || parse(s).is_none() { return bad("bad exclude") }
                skip.insert(s);
            }
        }
        let mut kind = q["kind"].s();
        if !kind.is_empty() && !KINDS.contains(&kind) {
            return bad("bad kind")
        }
        let s = one(c, "select * from mixed_rating", [])?;
        let rating = s["rating"].f();
        let mut lock = self.mixed.lock().unwrap_or_else(|e| e.into_inner());
        let Mixed { rng, sorted, recent, cache } = &mut *lock;
        let mut seen =
            rows(c,
                                "select item_key,max(ts) t from mixed_attempts group by item_key",
                                [])?.into_iter().map(|r|
                        (r["item_key"].s().to_owned(),
                            r["t"].f().to_bits() as i64)).collect::<HashMap<_, _>>();
        for k in recent.iter() {
            seen.insert(k.clone(), now().to_bits() as i64);
        }
        if kind.is_empty() {
            let x = rng.float();
            kind =
                if x < 0.6 {
                    "tactic"
                } else if x < 0.8 { "quiet" } else { "defend" }
        }
        let mut found = None;
        let fresh =
            |key: &str| !skip.contains(key) && !seen.contains_key(key);
        if kind != "tactic" {
            let mut games = self.practice_games(c)?;
            if !games.is_empty() && rng.float() < 0.6 {
                rng.shuffle(&mut games);
                let mut pool = vec![];
                for g in games.iter().take(6) {
                    let id = g["id"].s();
                    let key =
                        (id.to_owned(),
                            !one(c, "select 1 from analyses where game_id=?",
                                            [id])?.null());
                    if cache.len() > 300 { cache.clear() }
                    if let std::collections::hash_map::Entry::Vacant(v) =
                            cache.entry(key.clone()) {
                        v.insert(self.candidates(g,
                                &games::analysis(c, id)?["evals"]));
                    }
                    pool.extend(cache[&key].iter().filter(|v|
                                    v["kind"].s() == kind && fresh(v["key"].s())).cloned())
                }
                if !pool.is_empty() {
                    found = Some(pool.swap_remove(rng.pick(pool.len())))
                }
            }
            if found.is_none() {
                let near =
                    sorted.iter().copied().filter(|&i|
                                (self.bank[i]["rating"].f() - rating).abs() <=
                                    400.).collect::<Vec<_>>();
                let near = if near.is_empty() { &*sorted } else { &near };
                for i in rng.sample(near, 80.min(near.len())) {
                    let x = &self.bank[i];
                    let Ok(p) = Pos::parse(x["fen"].s()) else { continue };
                    if p.check() || p.legal().is_empty() ||
                            threats(p) != (kind == "defend") {
                        continue
                    }
                    let key =
                        format!("{}-{}",if
                            kind=="defend"{"dp"}else{"qp"},x["id"].s());
                    if fresh(&key) {
                        found =
                            Some(item(key, kind, x["fen"].s().into(),
                                    if p.w { "white" } else { "black" }, None, "puzzle"));
                        break
                    }
                }
            }
        }
        let out =
            if let Some(v) = found {
                v
            } else {
                let mut pool =
                    sorted.iter().map(|&i|
                                    &self.bank[i]).filter(|x|
                                skip.is_empty() ||
                                    !skip.contains(format!("t-{}",x["id"].s()).as_str())).collect::<Vec<_>>();
                let near = |p: &&J| (p["rating"].f() - rating).abs() <= 200.;
                if pool.iter().any(near) { pool.retain(near) }
                let seen =
                    seen.iter().filter_map(|(k, v)|
                                Some((k.strip_prefix("t-")?.to_owned(), *v))).collect();
                let Some(x) =
                    puzzles::choose(pool, rating, &seen, 8,
                        |n|
                            rng.pick(n)) else { return Ok(error(404, "no puzzles")) };
                obj!("key"=>format!("t-{}",x["id"].s()),"kind"=>"tactic","fen"=>&x["fen"],"moves"=>&x["moves"],"orientation"=>if
                    x["fen"].s().contains(" w "){"black"}else{"white"})
            };
        let key = out["key"].s();
        recent.push_back(key.into());
        if recent.len() > 60 { recent.pop_front(); }
        self.mark(format!("m:{key}"));
        ok(obj!("item"=>out,"rating"=>rating.round_ties_even()as
                i64,"attempts"=>&s["attempts"]))
    }
    pub fn mixed(&self, c: &Connection, path: &str, q: &J, b: &J, post: bool)
        -> Db<Reply> {
        match path {
            "next" => return self.next_mixed(c, q),
            "stats" => return ok(stats(c)?),
            "result" if post => (),
            _ => return not_found(),
        }
        if !matches!(b,J::Dict(_)) { return bad("bad body") }
        let key = b["item_key"].s();
        let Some((kind, id, ply)) =
            parse(key) else { return bad("bad item_key") };
        if kind != b["kind"].s() {
            return bad("kind does not match item_key")
        }
        let aid = b["attempt_id"].s();
        if !valid_id(aid, 64) { return bad("bad attempt_id") }
        if !b["ms"].within(0, 3600000) { return bad("bad ms") }
        let cls = &b["eval_loss_class"];
        let loss = &b["loss_cp"];
        let score =
            if kind == "tactic" {
                if !matches!(b["solved"],J::Bool(_)) ||
                        !matches!(b.get("hint_used"),None|Some(J::Bool(_))) {
                    return bad("bad solved or hint_used")
                }
                if b.get("wrong_moves").is_some_and(|x| !x.within(0, 50)) {
                    return bad("bad wrong_moves")
                }
                if !cls.null() || !loss.null() {
                    return bad("a tactic has no eval loss")
                }
                if !b["solved"].yes() {
                    0.
                } else if b["wrong_moves"].i() == 0 && !b["hint_used"].yes() {
                    1.
                } else { 0.5 }
            } else {
                let score =
                    match cls.s() {
                        "good" => 1.,
                        "inaccuracy" => 0.6,
                        "mistake" => 0.2,
                        "blunder" => 0.,
                        _ => return bad("bad eval_loss_class"),
                    };
                if !loss.within(0, 4000) { return bad("bad loss_cp") }
                if cls.s() != "good" &&
                        cls.s() !=
                            match loss.i() {
                                0..50 => "",
                                50..100 => "inaccuracy",
                                100..250 => "mistake",
                                _ => "blunder",
                            } {
                    return bad("eval_loss_class does not match loss_cp")
                }
                score
            };
        let prev =
            one(c, "select * from mixed_attempts where attempt_id=?", [aid])?;
        if prev.null() && !self.served(&format!("m:{key}")) {
            return Ok(error(409, "this item expired, load the next one"))
        }
        let (level, reveal) =
            if let Some(i) = ply {
                let g = games::game(c, id)?;
                if i >= g["sans"].arr().len() { return bad("unknown item") }
                (1000.,
                    obj!("kind"=>kind,"source"=>"game","game_id"=>id,"ply"=>i,"opponent"=>&g["opponent"],"date"=>&g["date"],"move_number"=>i/2+1))
            } else {
                let Some(p) =
                    self.bank.iter().find(|x|
                            x["id"].s() == id) else { return bad("unknown item") };
                (p["rating"].f(),
                    if kind == "tactic" {
                        obj!("kind"=>kind,"theme"=>&p["theme"],"themes"=>&p["themes"],"puzzle_rating"=>&p["rating"])
                    } else {
                        obj!("kind"=>kind,"source"=>"puzzle","puzzle_id"=>id)
                    })
            };
        let repeated = !prev.null();
        let (before, after, n, score) =
            if repeated {
                (prev["rating_before"].f(), prev["rating_after"].f(),
                    prev["n_after"].i(), prev["score"].f())
            } else {
                let s = one(c, "select * from mixed_rating", [])?;
                let before = s["rating"].f();
                let n = s["attempts"].i() + 1;
                let k = if n <= 20 { 48. } else { 24. };
                let after =
                    round1((before +
                                    k * (score - puzzles::expected(before, level))).max(100.));
                c.execute("insert into mixed_attempts(ts,kind,item_key,score,cls,loss_cp,ms,item_rating,rating_before,rating_after,n_after,attempt_id) values(?,?,?,?,?,?,?,?,?,?,?,?)",
                        params![now(),kind,key,score,cls,loss,b["ms"],level,before,after,n,aid])?;
                c.execute("update mixed_rating set rating=?,attempts=? where id=1",
                        params![after,n])?;
                c.execute("insert into mixed_kind values(?,1,?,?,?,?) on conflict(kind) do update set n=n+1,right_n=right_n+excluded.right_n,score_sum=score_sum+excluded.score_sum,loss_sum=loss_sum+excluded.loss_sum,loss_n=loss_n+excluded.loss_n",
                        params![kind,score>=1.,score,loss.i(),!loss.null()])?;
                log(c, "mixed_answer",
                    obj!("kind"=>kind,"item_key"=>key,"score"=>score,"class"=>cls,"loss_cp"=>loss,"ms"=>&b["ms"],"rating_after"=>after))?;
                (before, after, n, score)
            };
        ok(obj!("repeated"=>repeated,"score"=>score,"rating"=>after.round_ties_even()as
                i64,"delta"=>round1(after-before),"attempts"=>n,"reveal"=>reveal,"stats"=>stats(c)?))
    }
}
