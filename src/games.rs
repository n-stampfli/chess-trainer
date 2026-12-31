use super::*;

pub fn game(c: &Connection, id: &str) -> Db<J> {
    Ok(parsed(one(c, "select json from games where id=?", [id])?["json"].s()))
}

pub fn list(c: &Connection) -> Db<Vec<J>> {
    Ok(rows(c, "select json from games order by end_time desc,id limit 300",
                            [])?.iter().map(|r| parsed(r["json"].s())).collect())
}

pub fn analysis(c: &Connection, id: &str) -> Db<J> {
    let mut a =
        one(c, "select depth,evals from analyses where game_id=?", [id])?;
    let e = parsed(a["evals"].s());
    a.set("evals", e);
    Ok(a)
}

pub fn cp(e: &J) -> i64 {
    if e["mate"].null() {
        e["cp"].i().clamp(-1000, 1000)
    } else if e["mate"].i() > 0 { 1000 } else { -1000 }
}

pub fn review(e: &J, s: &J, color: &str) -> J {
    let mut moves = vec![];
    let mut sum = 0;
    let mut counts = obj!("inaccuracy"=>0,"mistake"=>0,"blunder"=>0);
    for i in (usize::from(color != "white")..s.arr().len()).step_by(2) {
        let (before, after) = (cp(&e[i]), -cp(&e[i + 1]));
        let best = &e[i]["best"];
        let played = &e[i]["played"];
        let loss =
            if !best.s().is_empty() && best == played {
                0
            } else { (before - after).max(0) };
        sum += loss;
        let class =
            if (before >= 700 && after >= 700) ||
                        (before <= -700 && after <= -700) || loss < 50 {
                None
            } else if loss >= 250 {
                Some("blunder")
            } else if loss >= 100 {
                Some("mistake")
            } else { Some("inaccuracy") };
        if let Some(k) = class { counts.set(k, counts[k].i() + 1) }
        moves.push(obj!("ply"=>i,"move_number"=>i/2+1,"san"=>&s[i],"loss"=>loss,"class"=>class,"best"=>best,"played"=>played,"eval_before"=>before,"eval_after"=>after))
    }
    let mut worst =
        moves.iter().filter(|m|
                        !m["class"].null()).cloned().collect::<Vec<_>>();
    worst.sort_by_key(|m| -m["loss"].i());
    worst.truncate(3);
    let avg =
        (sum as f64 / moves.len().max(1) as f64).round_ties_even() as i64;
    obj!("moves"=>moves,"worst"=>worst,"avg_loss"=>avg,"counts"=>counts)
}

fn validate(e: &J, n: usize) -> Option<String> {
    if e.arr().len() != n + 1 { return Some(format!("need {} evals",n+1)) }
    for (i, r) in e.arr().iter().enumerate() {
        if !matches!(r,J::Dict(_)) {
            return Some(format!("eval {i} is not an object"))
        }
        if (r["cp"].integer().is_none() && r["mate"].integer().is_none()) ||
                (!r["mate"].null() && r["mate"].integer().is_none()) {
            return Some(format!("eval {i} needs cp or mate"))
        }
        for k in ["best", "played"] {
            let s = r[k].s();
            if !matches!(r.get(k),None|Some(J::Str(_))) ||
                        (!s.is_empty() && !uci(s)) ||
                    (k == "played" && (s.is_empty() != (i == n))) {
                return Some(format!("eval {i} bad {k}"))
            }
        }
    }
    None
}

pub fn add(c: &Connection, id: &str, i: i64, fen: &str, moves: &J, kind: &str)
    -> Db<(String, bool)> {
    if kind == "manual" {
        c.execute("delete from user_puzzles_removed where game_id=? and ply=?",
                params![id,i])?;
    } else if !one(c,
                        "select 1 from user_puzzles_removed where game_id=? and ply=?",
                        params![id,i])?.null() {
        return Ok((String::new(), false))
    }
    let n =
        c.execute("insert or ignore into user_puzzles(game_id,ply,fen,moves,created,kind) values(?,?,?,?,?,?)",
                params![id,i,fen,format!("{} {}",moves[0].s(),moves[1].s()),now(),kind])?;
    let k =
        one(c, "select id from user_puzzles where game_id=? and ply=?",
                        params![id,i])?["id"].i();
    Ok((format!("u{k}"), n == 1))
}

// Extension failures are independent. An unavailable repertoire must
// not suppress a plan note, or vice versa.
fn optional<T>(label: &str, work: impl FnOnce() -> Db<T>) -> Option<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)) {
        Ok(Ok(value)) => return Some(value),
        Ok(Err(e)) => eprintln!("{label} failed: {e}"),
        Err(_) => eprintln!("{label} failed during computation"),
    }
    None
}

fn notes(c: &Connection, g: &J, tree: Option<&openings::Tree>, compute: bool) -> Vec<J> {
    let mut out = tree.and_then(|t| optional("opening note", || Ok(t.notes(g)))).unwrap_or_default();
    if let Some(plan) = optional("game plan note", || plans::notes(c, g, compute)) {
        out.extend(plan);
    }
    out
}

fn pending_key(id: &str) -> String { format!("autopuzzles_pending:{id}") }

// Called only after the analysis commits. The marker survives a failed
// hook, including a transaction-wide rollback or a process restart.
pub fn finish_analysis(c: &mut Connection, id: &str) {
    optional("automatic puzzle creation", || {
        let key = pending_key(id);
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if tx.execute("delete from meta where k=?", [&key])? == 0 {
            return Ok(())
        }
        let g = game(&tx, id)?;
        let saved = analysis(&tx, id)?;
        auto::create(&tx, &g, &saved["evals"])?;
        tx.commit()
    });
}

impl App {
    pub fn games(&self, c: &Connection, path: &[&str], b: &J, post: bool)
        -> Db<Reply> {
        let missing = || Ok(error(404, "not found"));
        if path.len() == 1 {
            let tree = optional("opening notes", || openings::Tree::load(c));
            let mut out = vec![];
            for g in list(c)? {
                let mut d = g.clone();
                let a = analysis(c, g["id"].s())?;
                d.set("opening", import::lookup(&self.book, &g).0);
                if let J::Dict(v) = &mut d { v.retain(|x| x.0 != "sans") }
                d.set("plies", g["sans"].arr().len());
                d.set("analysed", !a.null());
                if !a.null() {
                    d.set("worst_loss",
                        review(&a["evals"], &g["sans"],
                                                g["color"].s())["worst"].arr().iter().take(1).collect::<Vec<_>>())
                }
                d.set("notes", notes(c, &g, tree.as_ref(), self.take_note()));
                out.push(d)
            }
            let last = import::meta(c, "chesscom_last_refresh")?;
            return ok(obj!("games"=>out,"user"=>self.user.as_str(),"engine_depth"=>self.depth,"last_refresh"=>(last!=0.).then_some(last),"backoff_left"=>import::left(c)?))
        }
        let id = path[1];
        if !valid_id(id, 64) || path.len() != if post { 3 } else { 2 } {
            return missing()
        }
        let mut g = game(c, id)?;
        let a = analysis(c, id)?;
        let train = path.get(2) == Some(&"train");
        if train && (g.null() || a.null()) {
            return Ok(error(404, "unknown or unanalysed game"))
        }
        if g.null() { return Ok(error(404, "unknown game")) }
        let rv = |e: &J| review(e, &g["sans"], g["color"].s());
        if !post {
            let (opening, exit) = import::lookup(&self.book, &g);
            let r = (!a.null()).then(|| rv(&a["evals"]));
            g.set("opening", opening);
            g.set("book_exit", exit);
            g.set("analysis", a);
            g.set("review", r);
            g.set("engine_depth", self.depth);
            let tree = optional("opening notes", || openings::Tree::load(c));
            g.set("notes", notes(c, &g, tree.as_ref(), true));
            return ok(g)
        }
        if train {
            if ["ply", "fen", "moves"].iter().any(|k| b.get(k).is_none()) {
                return bad("need ply, fen, moves")
            }
            let i = b["ply"].i();
            let fen = b["fen"].s();
            let moves = &b["moves"];
            if i < 1 || !fen_ok(fen, i % 2 == 1) || moves.arr().len() != 2 ||
                    !moves.arr().iter().all(|x| uci(x.s())) {
                return bad("bad fields")
            }
            let r = rv(&a["evals"]);
            let Some(m) =
                r["moves"].arr().iter().find(|m|
                        m["ply"].i() == i &&
                            matches!(m["class"].s(),"mistake"|"blunder")) else {
                    return bad("only your own mistakes and blunders can be queued")
                };
            if moves[1] != m["best"] ||
                    moves[0] != a["evals"][i as usize - 1]["played"] {
                return bad("moves do not match the analysis")
            }
            let (pid, created) = add(c, id, i, fen, moves, "manual")?;
            log(c, "game_train",
                obj!("game"=>id,"ply"=>i,"created"=>created))?;
            return ok(obj!("puzzle_id"=>pid,"created"=>created,"queued"=>puzzles::user(c)?.len()))
        }
        if !matches!(b,J::Dict(_)) { return bad("bad body") }
        if !b["depth"].within(1, 40) { return bad("bad depth") }
        let (e, d) = (&b["evals"], b["depth"].i());
        if let Some(err) = validate(e, g["sans"].arr().len()) {
            return bad(&err)
        }
        if c.execute("insert into analyses values(?,?,?,?) on conflict(game_id) do update set depth=excluded.depth,created=excluded.created,evals=excluded.evals where excluded.depth>analyses.depth",
                        params![id,d,now(),dumps(e)])? == 0 {
            return ok(obj!("review"=>rv(&a["evals"]),"depth"=>&a["depth"],"kept_existing"=>true))
        }
        log(c, "game_analysed",
            obj!("game"=>id,"depth"=>d,"plies"=>e.arr().len()))?;
        c.execute("insert or replace into meta(k,v) values(?, '1')", [pending_key(id)])?;
        ok(obj!("review"=>rv(e),"depth"=>d))
    }
}

pub fn source(c: &Connection, mut p: J) -> Db<J> {
    if p["game_id"].null() { return Ok(p) }
    let id = p["game_id"].s();
    let g = game(c, id)?;
    if g.null() { p.set("source", J::Null); return Ok(p) }
    let i = p["ply"].i() as usize;
    let s = &g["sans"];
    let mut src =
        obj!("game_id"=>id,"kind"=>&p["kind"],"opponent"=>&g["opponent"],"date"=>&g["date"],"color"=>&g["color"],"move_number"=>i/2+1,"played_san"=>&s[i],"opp_san"=>&s[i.wrapping_sub(1)],"bot"=>g["source"].s()=="bot");
    let a = analysis(c, id)?;
    if !a.null() &&
            let Some(m) =
                review(&a["evals"], s,
                                    g["color"].s())["moves"].arr().iter().find(|m|
                        m["ply"].i() == i as i64) {
        src.set("loss", &m["loss"]);
        src.set("class", &m["class"])
    }
    p.set("source", src);
    Ok(p)
}

fn fen_ok(f: &str, w: bool) -> bool {
    let fields = f.split(' ').collect::<Vec<_>>();
    let [board, side, cast, ep, h, n] =
        fields.as_slice() else { return false };
    let digits =
        |x: &str, max|
            !x.is_empty() && x.len() <= max &&
                x.bytes().all(|b| b.is_ascii_digit());
    if *side != if w { "w" } else { "b" } ||
                        (*cast != "-" &&
                                (!(1..=4).contains(&cast.len()) ||
                                        !cast.chars().all(|c| "KQkq".contains(c)))) ||
                    !matches!(ep.as_bytes(),b"-"|[b'a'..=b'h',b'3'|b'6']) ||
                !digits(h, 3) || !digits(n, 4) {
        return false
    }
    let ranks = board.split('/').collect::<Vec<_>>();
    ranks.len() == 8 && board.matches('K').count() == 1 &&
                            board.matches('k').count() == 1 &&
                        board.matches('p').count() <= 8 &&
                    board.matches('P').count() <= 8 &&
                !ranks[0].contains(['P', 'p']) &&
            !ranks[7].contains(['P', 'p']) &&
        ranks.iter().all(|r|
                !r.as_bytes().windows(2).any(|v|
                                v.iter().all(u8::is_ascii_digit)) &&
                    r.bytes().map(|c|
                                    match c {
                                        b'1'..=b'8' => (c - b'0') as usize,
                                        _ if b"pnbrqkPNBRQK".contains(&c) => 1,
                                        _ => 99,
                                    }).sum::<usize>() == 8)
}
