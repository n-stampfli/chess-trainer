use super::*;
const Q: f64 = std::f64::consts::LN_10 / 400.;

fn words(s: &str) -> Vec<&str> { s.split_whitespace().collect() }

pub fn load() -> Vec<J> {
    std::fs::read_to_string(setting("CHESS_PUZZLES",
                                "puzzles/subset.csv")).unwrap().lines().skip(1).map(|s|
                {
                    let x = s.split(',').collect::<Vec<_>>();
                    obj!("id"=>x[0],"fen"=>x[1],"moves"=>words(x[2]),"rating"=>x[3].parse::<i64>().unwrap(),"theme"=>x[6],"themes"=>words(x[7]))
                }).collect()
}

fn rd(s: &J) -> f64 {
    if s["rd"].null() {
        (1. /
                        (1. / 122500. +
                                s["attempts"].f() * Q * Q * 0.25)).sqrt().max(60.)
    } else { s["rd"].f() }
}

fn stats(c: &Connection, t: &str) -> Db<J> {
    let s = one(c, "select * from theme_stats where theme=?", [t])?;
    Ok(if s.null() {
            obj!("rating"=>1000.,"rd"=>350.,"attempts"=>0,"solved"=>0)
        } else { s })
}

pub fn user(c: &Connection) -> Db<Vec<J>> {
    Ok(rows(c, "select * from user_puzzles order by id",
                            [])?.iter().map(|r|
                    obj!("id"=>format!("u{}",r["id"].i()),"fen"=>&r["fen"],"moves"=>words(r["moves"].s()),"rating"=>900,"theme"=>"mygames","themes"=>vec!["mygames"],"game_id"=>&r["game_id"],"ply"=>&r["ply"],"kind"=>&r["kind"])).collect())
}

pub fn choose<'a>(mut pool: Vec<&'a J>, rating: f64,
    seen: &HashMap<String, i64>, spread: usize,
    rng: impl FnOnce(usize) -> usize) -> Option<&'a J> {
    if pool.is_empty() { return None }
    if pool.iter().any(|p| !seen.contains_key(p["id"].s())) {
        pool.retain(|p| !seen.contains_key(p["id"].s()))
    } else if pool.len() > spread * 4 {
        let mut ids =
            pool.iter().map(|p| seen[p["id"].s()]).collect::<Vec<_>>();
        ids.sort_unstable();
        pool.retain(|p| seen[p["id"].s()] <= ids[spread * 4 - 1])
    }
    let above = pool.iter().any(|p| p["rating"].f() >= rating);
    if above { pool.retain(|p| p["rating"].f() >= rating) }
    let key = |p: &&J| if above { p["rating"].i() } else { -p["rating"].i() };
    let cmp =
        |a: &&J, b: &&J|
            key(a).cmp(&key(b)).then_with(|| a["id"].s().cmp(b["id"].s()));
    if pool.len() > spread {
        pool.select_nth_unstable_by(spread, cmp);
        pool.truncate(spread)
    }
    pool.sort_by(cmp);
    Some(pool[rng(pool.len())])
}

fn own_pick(c: &Connection, items: &[J], exclude: &str) -> Db<Option<J>> {
    let sr =
        rows(c, "select * from autopuzzles_sr",
                            [])?.into_iter().map(|r|
                    (r["puzzle_id"].s().to_owned(),
                        r)).collect::<HashMap<_, _>>();
    let mut v =
        items.iter().filter(|p| p["id"].s() != exclude).collect::<Vec<_>>();
    v.sort_by(|a, b|
            {
                let key =
                    |p: &&J|
                        match sr.get(p["id"].s()) {
                            Some(r) if r["fails"].i() > 0 && r["due"].f() <= now() =>
                                (0, r["due"].f()),
                            None => (1, -p["id"].s()[1..].parse::<f64>().unwrap()),
                            Some(r) => (2, r["due"].f()),
                        };
                key(a).partial_cmp(&key(b)).unwrap()
            });
    let n =
        v.iter().take(3).take_while(|p|
                    !sr.contains_key(p["id"].s())).count();
    Ok(v.get(if n > 0 { pick(n) } else { 0 }).copied().cloned())
}

impl App {
    fn find(&self, c: &Connection, id: &str) -> Db<Option<J>> {
        if let Some(p) = self.bank.iter().find(|p| p["id"].s() == id) {
            return Ok(Some(p.clone()))
        }
        Ok(user(c)?.into_iter().find(|p| p["id"].s() == id))
    }
    pub fn puzzles(&self, c: &Connection, path: &[&str], q: &J, b: &J,
        post: bool) -> Db<Reply> {
        let t = q["theme"].s();
        match path {
            ["themes"] | ["progress"] => {
                let mut out = vec![];
                let mut total = 0;
                let mut ratings = vec![];
                for theme in &self.themes {
                    let id = theme["id"].s();
                    let s = stats(c, id)?;
                    let n = s["attempts"].i();
                    total += n;
                    if path[0] == "themes" {
                        let mut a = theme.clone();
                        a.set("count",
                            if id == "mygames" {
                                user(c)?.len()
                            } else {
                                self.bank.iter().filter(|p| p["theme"].s() == id).count()
                            });
                        a.set("rating", &s["rating"]);
                        a.set("attempts", n);
                        a.set("solved", &s["solved"]);
                        a.set("set_done", n % 10);
                        a.set("set_size", 10);
                        out.push(a)
                    } else {
                        if n > 0 { ratings.push(s["rating"].f()) }
                        let history =
                            rows(c,
                                                    "select rating_after from attempts where theme=? order by id desc limit 30",
                                                    [id])?.iter().rev().map(|r|
                                        r["rating_after"].clone()).collect::<Vec<_>>();
                        out.push(obj!("id"=>id,"name"=>&theme["name"],"rating"=>&s["rating"],"rd"=>round1(rd(&s)),"provisional"=>n<20,"attempts"=>n,"solved"=>&s["solved"],"history"=>history))
                    }
                }
                if path[0] == "themes" { return ok(out) }
                let mut recent =
                    rows(c,
                            "SELECT ts, theme, puzzle_id, puzzle_rating, score, rating_after FROM attempts ORDER BY id DESC LIMIT 15",
                            [])?;
                for r in &mut recent {
                    let name =
                        self.themes.iter().find(|x|
                                        x["id"] ==
                                            r["theme"]).map_or(&r["theme"], |x| &x["name"]).clone();
                    r.set("name", name)
                }
                ok(obj!("themes"=>out,"overall"=>if
                        ratings.is_empty(){1000.}else{round1(ratings.iter().sum::<f64>()/ratings.len()
                            as
                            f64)},"total_attempts"=>total,"recent"=>recent,"start_rating"=>1000.))
            }
            ["next"] => {
                if !self.themes.iter().any(|x| x["id"].s() == t) {
                    return Ok(error(404, "unknown theme"))
                }
                let s = stats(c, t)?;
                let n = s["attempts"].i();
                let ex = q["exclude"].s();
                let p =
                    if t == "mygames" {
                        own_pick(c, &user(c)?, ex)?
                    } else {
                        let seen =
                            rows(c,
                                                "select puzzle_id,max(id) m from attempts where theme=? group by puzzle_id",
                                                [t])?.iter().map(|r|
                                        (r["puzzle_id"].s().into(), r["m"].i())).collect();
                        choose(self.theme_index.get(t).into_iter().flatten().map(|&i| &self.bank[i]).filter(|p|p["id"].s()!=ex).collect(),
                                s["rating"].f(), &seen, 5, pick).cloned()
                    };
                let Some(p) =
                    p else {
                        return Ok(error(404,
                                    if t == "mygames" {
                                        "no puzzles for this theme yet"
                                    } else { "no puzzles for this theme" }))
                    };
                self.mark(format!("p:{}",p["id"].s()));
                ok(obj!("puzzle"=>games::source(c,p)?,"rating"=>&s["rating"],"attempts"=>n,"provisional"=>n<20,"set_done"=>n%10,"set_size"=>10))
            }
            ["puzzle", id] if valid_id(id, 16) => {
                if let Some(p) = self.find(c, id)? &&
                        (p["theme"].s() == "mygames" ||
                                    self.served(&format!("p:{id}")) ||
                                !one(c, "select 1 from attempts where puzzle_id=? limit 1",
                                                [id])?.null()) {
                    self.mark(format!("p:{id}"));
                    return ok(obj!("puzzle"=>games::source(c,p)?))
                }
                Ok(error(404, "unknown puzzle"))
            }
            ["puzzles", id, "delete"] if post => {
                let k = &id[1..];
                c.execute("insert or ignore into user_puzzles_removed select game_id,ply from user_puzzles where id=?",
                        [k])?;
                if c.execute("delete from user_puzzles where id=?", [k])? == 0
                    {
                    return Ok(error(404, "unknown puzzle"))
                }
                log(c, "puzzle_removed", obj!("puzzle_id"=>*id))?;
                ok(obj!("queued"=>user(c)?.len()))
            }
            ["result"] if post => self.result(c, b),
            _ => Ok(error(404, "not found")),
        }
    }
    fn result(&self, c: &Connection, b: &J) -> Db<Reply> {
        if ["puzzle_id", "theme", "solved", "wrong_moves",
                            "hint_used"].iter().any(|k| b.get(k).is_none()) {
            return bad("need puzzle_id, theme, solved, wrong_moves, hint_used")
        }
        let (id, t, aid) =
            (b["puzzle_id"].s(), b["theme"].s(), &b["attempt_id"]);
        if !matches!(b["puzzle_id"],J::Str(_)) ||
                        !matches!(b["solved"],J::Bool(_)) ||
                    !matches!(b["hint_used"],J::Bool(_)) ||
                !b["wrong_moves"].within(0, 50) {
            return bad("bad field types")
        }
        if !aid.null() && !valid_id(aid.s(), 64) {
            return bad("bad attempt_id")
        }
        let m = &b["moves"];
        if !matches!(m,J::Null|J::List(_)) || m.arr().len() > 60 {
            return bad("bad moves")
        }
        let mut moves = vec![];
        let mut mine = HashSet::new();
        let mut ms = 0;
        for e in m.arr() {
            if e.fields().iter().any(|(k, _)|
                                            !matches!(k.as_str(),"i"|"m"|"ms"|"ok"|"hint")) ||
                                    !uci(e["m"].s()) || !matches!(e["ok"],J::Bool(_)) ||
                            !matches!(e.get("hint"),None|Some(J::Bool(_))) ||
                        !e["i"].within(0, 60) || !e["ms"].within(0, 3600000) {
                return bad("bad moves")
            }
            ms += e["ms"].i();
            mine.insert(e["i"].i());
            moves.push(obj!("i"=>&e["i"],"m"=>&e["m"],"ms"=>&e["ms"],"ok"=>&e["ok"],"hint"=>e["hint"].yes()))
        }
        let prev =
            one(c, "select * from attempts where attempt_id=?", [aid])?;
        if prev.null() && !self.served(&format!("p:{id}")) {
            return Ok(error(409, "this puzzle expired, load the next one"))
        }
        let Some(p) =
            self.find(c,
                        id)?.filter(|p|
                    p["theme"].s() ==
                        t) else { return bad("unknown puzzle for this theme") };
        let (score, before, after, n, row) =
            if !prev.null() {
                if prev["theme"].s() != t || prev["puzzle_id"].s() != id {
                    return bad("attempt id already used for another puzzle")
                }
                (prev["score"].f(), prev["rating_before"].f(),
                    prev["rating_after"].f(), prev["n_after"].i(),
                    prev["id"].i())
            } else {
                let score =
                    if !b["solved"].yes() {
                        0.
                    } else if b["wrong_moves"].i() == 0 && !b["hint_used"].yes()
                        {
                        1.
                    } else { 0.5 };
                let s = stats(c, t)?;
                let n = s["attempts"].i() + 1;
                let before = s["rating"].f();
                let r = rd(&s);
                let e = expected(before, p["rating"].f());
                let inv = 1. / r.powf(2.) + Q * Q * e * (1. - e);
                let mut delta = Q / inv * (score - e);
                if r > 100. &&
                        ((delta > 0. && score >= 1. && !moves.is_empty() &&
                                        ms <= 6000 * mine.len() as i64) ||
                                (delta < 0. && score <= 0.)) {
                    delta *= 1.3
                }
                let after = round1((before + delta).max(100.));
                let next = round1((1. / inv).sqrt().max(60.));
                c.execute("insert into theme_stats(theme,rating,attempts,solved,rd) values(?,?,?,?,?) on conflict(theme) do update set rating=excluded.rating,attempts=excluded.attempts,solved=excluded.solved,rd=excluded.rd",
                        params![t,after,n,s["solved"].i()+i64::from(score>0.),next])?;
                c.execute("insert into attempts(ts,theme,puzzle_id,puzzle_rating,score,rating_before,rating_after,attempt_id,n_after) values(?,?,?,?,?,?,?,?,?)",
                        params![now(),t,id,p["rating"],score,before,after,aid,n])?;
                let row = c.last_insert_rowid();
                log(c, "puzzle_attempt",
                    obj!("puzzle_id"=>id,"theme"=>t,"puzzle_rating"=>&p["rating"],"solved"=>&b["solved"],"wrong_moves"=>&b["wrong_moves"],"hint_used"=>&b["hint_used"],"score"=>score,"rating_before"=>before,"rating_after"=>after,"attempts"=>n,"attempt_id"=>aid,"total_ms"=>(!moves.is_empty()).then_some(ms),"moves"=>moves))?;
                if t == "mygames" {
                    let sr =
                        one(c, "select * from autopuzzles_sr where puzzle_id=?",
                                [id])?;
                    let bx =
                        if score == 0. {
                            0
                        } else { (sr["box"].i() + i64::from(score == 1.)).min(4) };
                    c.execute("insert or replace into autopuzzles_sr values(?,?,?,?,?)",
                            params![id,bx,now()+[600.,86400.,259200.,604800.,1814400.][bx
                                as usize],now(),sr["fails"].i()+i64::from(score==0.)])?;
                }
                (score, before, after, n, row)
            };
        let mut out =
            obj!("score"=>score,"rating_before"=>before,"rating_after"=>after,"delta"=>round1(after-before),"attempts"=>n,"provisional"=>n<20,"set_done"=>n%10,"set_size"=>10);
        if n % 10 == 0 {
            let mut items =
                rows(c,
                        "select puzzle_id,score from attempts where theme=? and id<=? order by id desc limit 10",
                        params![t,row])?;
            items.reverse();
            out.set("set_scores",
                items.iter().map(|r| &r["score"]).collect::<Vec<_>>());
            out.set("set_items", items)
        }
        ok(out)
    }
}

pub fn expected(r: f64, p: f64) -> f64 {
    1. / (1. + 10f64.powf((p - r) / 400.))
}
