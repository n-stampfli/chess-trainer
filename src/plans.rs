use super::*;
use chess::{color, name, label, replay, Replay};
use strategy::{choices, home};

fn decks() -> &'static [J] {
    static DATA: std::sync::OnceLock<J> = std::sync::OnceLock::new();
    DATA.get_or_init(|| parsed(include_str!("cards.json"))).arr()
}

fn deck(id: &str) -> Option<&'static J> {
    decks().iter().find(|d| d["card"]["id"].s() == id)
}

fn problem(g: &J, rep: &Replay) -> Option<(&'static str, String)> {
    let w = g["color"].s() == "white";
    let own =
        rep.iter().enumerate().filter(|(_, x)|
                    x.0.w == w).collect::<Vec<_>>();
    if own.len() < 12 { return None }
    let castle =
        own.iter().position(|(i, _)| g["sans"][*i].s().starts_with("O-O"));
    let (_, (p, m)) = own[11];
    let h = home(&p.apply(*m), w);
    let mut early = None;
    let mut repeat = None;
    let mut track = HashMap::new();
    for (n, (_, (p, m))) in own.iter().take(10).enumerate() {
        let c = p.b[m.0].to_ascii_lowercase();
        if c == b'p' { continue }
        if n < 6 && c == b'q' && early.is_none() {
            let v = home(p, w);
            if v.len() >= 2 { early = Some((n + 1, v.len())) }
        }
        let count = track.remove(&m.0).unwrap_or(0) + 1;
        track.insert(m.1, count);
        if count >= 3 && repeat.is_none() { repeat = Some(label(c)) }
    }
    let msg =
        if let Some(at) = castle {
            if h.len() >= 2 {
                format!("pieces undeveloped at move 12 ({} still at home).",h.into_iter().map(name).collect::<Vec<_>>().join(", "))
            } else if let Some((n, k)) = early {
                format!("your queen came out at move {n} while {k} pieces were still at home.")
            } else if let Some(piece) = repeat {
                format!("you moved the same {piece} three times in the first ten moves.")
            } else {
                return Some(("ok",
                            format!("Plan check: you castled on move {} and had your pieces out by move 12.",at+1)))
            }
        } else {
            format!("your king never castled (it was still in the middle after {} moves).",own.len())
        };
    Some(("problem", format!("Your plan problem in this game: {msg}")))
}

pub fn notes(c: &Connection, g: &J, compute: bool)
    -> Db<Vec<J>> {
    let mut out = vec![];
    if g["sans"].arr().is_empty() { return Ok(out) }
    let key = format!("v2:{}",g["id"].s());
    let row =
        one(c, "select kind,text from plans_gamenotes where game_id=?",
                [&key])?;
    let (kind, text) =
        if row.null() {
            if !compute || c.is_autocommit() { return Ok(out) }
            let (k, t) =
                replay(g,
                            &J::Null).and_then(|r|
                            problem(g, &r)).unwrap_or(("none", String::new()));
            c.execute("insert or replace into plans_gamenotes values(?,?,?,?)",
                    params![key,now(),k,t])?;
            (k, t)
        } else { (row["kind"].s(), row["text"].s().to_owned()) };
    if kind != "none" {
        out.push(obj!("text"=>text,"href"=>"#/plans","link_text"=>"Practice plans","kind"=>if
                kind=="problem"{"plan"}else{"plan_ok"}))
    }
    Ok(out)
}
type Groups = Vec<(String, Vec<J>)>;

fn group(by: &mut Groups, k: String, item: J) {
    if let Some(x) = by.iter_mut().find(|x| x.0 == k) {
        x.1.push(item)
    } else { by.push((k, vec![item])) }
}

fn take(mut by: Groups, n: usize, r: &mut Rng) -> Vec<J> {
    r.shuffle(&mut by);
    let mut out = vec![];
    while out.len() < n && by.iter().any(|x| !x.1.is_empty()) {
        for (_, v) in &mut by {
            if out.len() < n && let Some(x) = v.pop() { out.push(x) }
        }
    }
    out
}

impl App {
    fn questions(&self, c: &Connection, n: usize, r: &mut Rng) -> Db<Reply> {
        let mut games = self.practice_games(c)?;
        r.shuffle(&mut games);
        let mut by = vec![];
        let mut scanned = 0;
        for g in &games {
            if scanned >= 8 { break }
            let id = g["id"].s();
            let Some(rep) =
                replay(g,
                    &games::analysis(c, id)?["evals"]) else { continue };
            scanned += 1;
            let mut plies =
                (14..rep.len().min(70)).filter(|i|
                            (i % 2 == 0) ==
                                (g["color"].s() == "white")).collect::<Vec<_>>();
            r.shuffle(&mut plies);
            for &i in plies.iter().take(10) {
                let p = rep[i].0;
                if let Some((k, v)) = choices(&p, r) {
                    group(&mut by, k,
                        obj!("key"=>format!("g{id}-{i}"),"source"=>"game","fen"=>p.fen(),"color"=>color(p.w),"last"=>rep[i-1].1.text(),"choices"=>v,"rule_of_thumb"=>true,"game_id"=>id,"ply"=>i,"opponent"=>&g["opponent"],"move_number"=>i/2+1))
                }
            }
        }
        let mut items = take(by, (n as f64 * 0.7) as usize, r);
        let mut pool = self.bank.iter().collect::<Vec<_>>();
        pool.sort_by_key(|p| p["id"].s());
        r.shuffle(&mut pool);
        let mut by = vec![];
        let mut found = 0;
        for x in pool.iter().take(400) {
            let id = x["id"].s();
            if let Ok(p) = Pos::parse(x["fen"].s()) &&
                    let Some((k, v)) = choices(&p, r) {
                group(&mut by, k,
                    obj!("key"=>format!("p{id}"),"source"=>"puzzle","fen"=>p.fen(),"color"=>color(p.w),"last"=>J::Null,"choices"=>v,"rule_of_thumb"=>true,"puzzle_id"=>id));
                found += 1;
                if found >= n * 4 { break }
            }
        }
        items.extend(take(by, n - items.len(), r));
        r.shuffle(&mut items);
        ok(obj!("items"=>items,"games"=>games.len()))
    }
    pub fn plans(&self, c: &Connection, path: &[&str], q: &J, b: &J,
        post: bool) -> Db<Reply> {
        match path {
            ["questions"] | ["card", _] => {
                if let Some(id) = path.get(1) {
                    if id.len() > 20 || id.is_empty() ||
                            !id.bytes().all(|x| x.is_ascii_lowercase() || x == b'_') {
                        return not_found()
                    }
                    if deck(id).is_none() {
                        return Ok(error(404, "unknown card"))
                    }
                }
                let Some((n, mut r)) =
                    n_seed(q, 8,
                        30) else { return bad("n must be 1..30, seed a number") };
                if path.len() == 1 { return self.questions(c, n, &mut r) }
                let id = path[1];
                let d = deck(id).unwrap();
                let qs = d["questions"].arr();
                let mut idx = (0..qs.len()).collect::<Vec<_>>();
                r.shuffle(&mut idx);
                let items =
                    idx.into_iter().filter(|&i|
                                        !qs[i].null()).take(n).map(|i|
                                {
                                    let v = &qs[i];
                                    obj!("key"=>format!("{id}-{i}"),"source"=>"card","card"=>id,"fen"=>&v["fen"],"color"=>v["fen"].s().split(' ').nth(1),"last"=>J::Null,"question"=>&v["question"],"choices"=>&v["choices"],"rule_of_thumb"=>true)
                                }).collect::<Vec<_>>();
                ok(obj!("card"=>&d["card"],"items"=>items))
            }
            ["cards"] => {
                let mut cards = vec![];
                for d in decks() {
                    let mut a = d["card"].clone();
                    let s =
                        one(c,
                                "select count(*) n,coalesce(sum(correct),0) ok from plans_answers where kind='card' and card=?",
                                [&a["id"]])?;
                    a.set("drills",
                        d["questions"].arr().iter().filter(|x| !x.null()).count());
                    a.set("answers", &s["n"]);
                    a.set("correct", &s["ok"]);
                    cards.push(a)
                }
                ok(obj!("cards"=>cards))
            }
            ["stats"] => {
                let mut out = obj!();
                for k in ["plan", "card"] {
                    let s =
                        one(c,
                                "select count(*) n,coalesce(sum(correct),0) ok from plans_answers where kind=?",
                                [k])?;
                    out.set(k,
                        obj!("n"=>&s["n"],"correct"=>&s["ok"],"accuracy"=>(s["n"].i()>0).then(||round3(s["ok"].f()/s["n"].f()))))
                }
                ok(out)
            }
            ["answer"] if post => {
                if !matches!(b,J::Dict(_)) { return bad("bad body") }
                let (kind, key, ch, ms) =
                    (b["kind"].s(), b["item_key"].s(), b["choice"].s(),
                        &b["ms"]);
                if !matches!(kind,"card"|"plan") { return bad("bad kind") }
                if !matches!(b["item_key"],J::Str(_)) || key.len() > 90 {
                    return bad("bad item_key")
                }
                if !valid_id(ch, 16) { return bad("bad choice") }
                if !ms.within(0, 3600000) { return bad("bad ms") }
                for k in ["attempt_id", "session_id"] {
                    if !b[k].null() && !valid_id(b[k].s(), 64) {
                        return bad(&format!("bad {k}"))
                    }
                }
                let mut card = None;
                let mut res =
                    if kind == "card" {
                        let Some((id, i)) =
                            split_index(key) else { return bad("bad item_key") };
                        let Some(d) = deck(id) else { return bad("bad item_key") };
                        card = Some(id);
                        let Some(v) =
                            d["questions"].arr().get(i) else {
                                return bad("unknown position")
                            };
                        if v.null() { return bad("no question for this position") }
                        let cs = v["choices"].arr();
                        if !cs.iter().any(|x| x["id"].s() == ch) {
                            return bad("not one of the choices")
                        }
                        obj!("answer"=>&v["answer"],"text"=>cs.iter().find(|x|x["id"]==v["answer"]).map(|x|&x["text"]),"why"=>&v["why"],"squares"=>&v["squares"])
                    } else {
                        let gid =
                            key.strip_prefix('g').and_then(split_index).filter(|x|
                                    valid_id(x.0, 64));
                        let pid =
                            key.strip_prefix('p').filter(|id| valid_id(id, 64));
                        if gid.is_none() && pid.is_none() {
                            return bad("bad item_key")
                        }
                        if !strategy::ORDER.contains(&ch) {
                            return bad("unknown plan")
                        }
                        let pos =
                            if let Some((id, i)) = gid {
                                replay(&games::game(c, id)?,
                                        &games::analysis(c,
                                                        id)?["evals"]).and_then(|v| v.get(i).map(|x| x.0))
                            } else {
                                self.bank.iter().find(|p|
                                            p["id"].s() ==
                                                pid.unwrap()).and_then(|p| Pos::parse(p["fen"].s()).ok())
                            };
                        let Some(p) = pos else { return bad("unknown position") };
                        let facts = strategy::facts(&p);
                        let Some((id, v)) =
                            facts.fields().first() else {
                                return bad("no plan for this position")
                            };
                        obj!("answer"=>id.as_str(),"text"=>&v["text"],"why"=>&v["why"],"squares"=>&v["squares"])
                    };
                let prev =
                    one(c, "select * from plans_answers where attempt_id=?",
                            [&b["attempt_id"]])?;
                let mut correct = ch == res["answer"].s();
                if prev.null() {
                    c.execute("insert into plans_answers(ts,kind,card,item_key,choice,answer,correct,ms,session_id,attempt_id) values(?,?,?,?,?,?,?,?,?,?)",
                            params![now(),kind,card,key,ch,res["answer"],correct,ms,b["session_id"],b["attempt_id"]])?;
                    log(c, "plan_answer",
                        obj!("kind"=>kind,"item_key"=>key,"correct"=>correct,"ms"=>ms))?
                } else {
                    if prev["kind"].s() != kind || prev["item_key"].s() != key {
                        return bad("attempt id already used for another answer")
                    }
                    correct = prev["correct"].i() != 0;
                    res.set("answer", &prev["answer"]);
                    res.set("choice", &prev["choice"])
                }
                res.set("correct", correct);
                res.set("recorded", prev.null());
                ok(res)
            }
            _ => not_found(),
        }
    }
}
