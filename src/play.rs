use super::*;
const NAMES: [&str; 11] =
    ["Pip", "Sunny", "Rook", "Maple", "Ash", "Birch", "Cedar", "Dune",
            "Ember", "Frost", "Gale"];
const DRAW: &str = "1/2-1/2";

fn loss(w: bool) -> &'static str { if w { "0-1" } else { "1-0" } }

fn secs(s: &str) -> i64 {
    match s { "10+0" => 600, "15+10" => 900, "30+0" => 1800, _ => 0, }
}

fn name(g: &J) -> &'static str {
    NAMES[(g["level"].i() as usize - 400) / 200]
}

fn rated(g: &J) -> bool {
    !g["coach"].yes() && !g["warn"].yes() && g["takebacks"].i() == 0 &&
        g["hints"]["move"].i() == 0
}

fn hints(g: &J) -> J {
    g.get("hints").cloned().unwrap_or_else(||
            obj!("idea"=>0,"where"=>0,"move"=>0))
}

fn board(g: &J) -> (Pos, usize) {
    let mut p = Pos::start();
    let mut counts = HashMap::new();
    let mut n = 1;
    counts.insert(p.key(), 1);
    for s in g["moves"].arr() {
        p = p.apply(p.get(s.s()).expect("invalid saved move"));
        let count = counts.entry(p.key()).or_default();
        *count += 1;
        n = *count
    }
    (p, n)
}

fn terminal(p: &Pos, count: usize) -> Option<(&'static str, &'static str)> {
    if p.legal().is_empty() {
        return Some(if p.check() {
                    (loss(p.w), "checkmate")
                } else { (DRAW, "stalemate") })
    }
    let pieces =
        (0..64).filter(|&i| chess::value(p.b[i]) != 0).collect::<Vec<_>>();
    let shade = |i: usize| (i / 8 + i % 8) % 2;
    if match pieces.as_slice() {
            [] => true,
            [i] => chess::value(p.b[*i]) == 3,
            [i, j] =>
                matches!((p.b[*i],p.b[*j]),(b'B',b'b')|(b'b',b'B')) &&
                    shade(*i) == shade(*j),
            _ => false,
        } {
        return Some((DRAW, "insufficient"))
    }
    if p.half >= 100 { return Some((DRAW, "fifty")) }
    if count >= 3 { return Some((DRAW, "threefold")) }
    None
}

fn public(g: &J) -> J {
    if g.null() { return J::Null }
    let mut out = obj!();
    for k in
        ["id", "level", "color", "clock", "coach", "slow", "warn", "moves",
                "clocks", "takebacks", "log"] {
        out.set(k, &g[k])
    }
    out.set("hints", hints(g));
    out.set("name", name(g));
    let (p, n) = board(g);
    let end = terminal(&p, n);
    out.set("status",
        obj!("over"=>end.is_some(),"result"=>end.map(|x|x.0),"reason"=>end.map(|x|x.1)));
    out
}

fn state(c: &Connection, g: &J) -> Db<Reply> {
    let mut a = None;
    let mut kind = "chess.com";
    for row in
        rows(c,
                "select json from games where month_url!='bot://play' order by end_time desc,id limit 300",
                [])? {
        let x = parsed(row["json"].s());
        if x["source"].s() != "bot" && let Some(v) = x["my_rating"].integer()
            {
            a.get_or_insert(v);
            if x["time_class"].s() == "rapid" {
                a = Some(v);
                kind = "rapid";
                break
            }
        }
    }
    let mut bots = vec![];
    let mut eff = vec![];
    let mut pooled = 0.;
    let mut n = 0;
    for (i, name) in NAMES.iter().enumerate() {
        let lv = 400 + i as i64 * 200;
        let r = one(c, "select * from play_bots where level=?", [lv])?;
        let games = r["games"].i();
        let cal = games >= 5;
        let (w, d, l) = (r["wins"].i(), r["draws"].i(), r["losses"].i());
        let like =
            a.filter(|x|
                        cal &&
                            *x !=
                                0).map(|x|
                    {
                        let s =
                            ((w as f64 + 0.5 * d as f64 + 0.5) /
                                        (w + d + l + 1) as f64).clamp(0.03, 0.97);
                        (x as f64 - 400. * (s / (1. - s)).log10()).round_ties_even()
                            as i64
                    });
        eff.push((lv, like.unwrap_or(lv)));
        if cal { pooled += r["rating"].f() * games as f64; n += games }
        bots.push(obj!("level"=>lv,"name"=>*name,"games"=>games,"wins"=>w,"draws"=>d,"losses"=>l,"calibrated"=>cal,"you_play_like"=>cal.then(||r["rating"].f().round_ties_even()as
                i64),"plays_like"=>like))
    }
    let (target, why) =
        if let Some(x) = a.filter(|x| *x != 0) {
            (x as f64, format!("your chess.com {kind} rating ({x})"))
        } else if n > 0 {
            (pooled / n as f64, "your results against the bots".into())
        } else { (600., "a gentle start".into()) };
    let lv =
        eff.into_iter().min_by(|x, y|
                        (x.1 as f64 -
                                        target).abs().total_cmp(&(y.1 as f64 -
                                            target).abs())).unwrap().0;
    ok(obj!("active"=>public(g),"bots"=>bots,"suggestion"=>obj!("level"=>lv,"why"=>why),"anchor"=>a,"min_games"=>5))
}

fn clock(g: &J) -> ([i64; 2], usize) {
    let s = if g["sclk"].null() { &g["clocks"] } else { &g["sclk"] };
    let mut t = [s[0].i(), s[1].i()];
    let run = g["moves"].arr().len() % 2;
    let ts =
        g.get("turn_ts").or_else(|| g.get("updated")).map_or_else(now, J::f);
    t[run] -= ((now() - ts) * 1000.) as i64;
    (t, run)
}

fn save(c: &Connection, g: &mut J) -> Db<()> {
    g.set("updated", now());
    c.execute("update play_active set json=?,updated=? where id=?",
            params![dumps(g),g["updated"],g["id"]])?;
    Ok(())
}

fn finished(r: &J) -> J {
    obj!("id"=>&r["id"],"game_id"=>&r["id"],"level"=>&r["level"],"result"=>&r["result"],"rated"=>r["rated"].i()!=0,"rating_before"=>&r["rating_before"],"rating_after"=>&r["rating_after"])
}

impl App {
    fn finish(&self, c: &Connection, g: &J, result: &str, reason: &str)
        -> Db<J> {
        let id = format!("bot-{}",g["id"].s());
        let white = g["color"].s() == "white";
        let res =
            if result == DRAW {
                "draw"
            } else if result == loss(white) { "loss" } else { "win" };
        let lv = g["level"].i();
        let bot = format!("{} (bot {lv})",name(g));
        let user =
            if self.user.is_empty() {
                "Player".into()
            } else { self.user.chars().take(30).collect::<String>() };
        let ts = now();
        let date = py::date_text(ts as i64 / 86400).replace('-', ".");
        let mut p = Pos::start();
        let mut sans = vec![];
        let mut movetext = String::new();
        for u in g["moves"].arr() {
            let m = p.get(u.s()).unwrap();
            let s = p.san(m, &p.legal());
            if p.w { movetext += &format!("{}. ",p.full) }
            movetext += &s;
            movetext.push(' ');
            sans.push(s);
            p = p.apply(m)
        }
        let clock = g["clock"].s();
        let tc =
            if clock == "none" {
                "none".into()
            } else {
                format!("{}+{}",secs(clock),if clock=="15+10"{10}else{0})
            };
        let mut rec =
            obj!("id"=>id.as_str(),"url"=>"","end_time"=>ts as
                i64,"date"=>date.as_str(),"color"=>&g["color"],"opponent"=>bot.as_str(),"my_rating"=>J::Null,"opp_rating"=>lv,"result"=>res,"reason"=>reason,"time_control"=>tc.as_str(),"time_class"=>"bot","rated"=>false,"sans"=>sans,"source"=>"bot","bot_level"=>lv,"bot_name"=>name(g),"takebacks"=>&g["takebacks"],"hints"=>hints(g),"coach"=>&g["coach"],"slow"=>&g["slow"],"pgn_result"=>result,"coach_log"=>&g["log"]);
        let mut pgn = String::new();
        for (k, v) in
            [("Event", "Play vs bot"), ("Site", "Chess Trainer"),
                    ("Date", &date), ("Round", "-"),
                    ("White", if white { &user } else { &bot }),
                    ("Black", if white { &bot } else { &user }),
                    ("Result", result),
                    ("TimeControl", if tc == "none" { "-" } else { &tc }),
                    ("BotLevel", &lv.to_string()),
                    ("Takebacks", &g["takebacks"].i().to_string()),
                    ("Coach", if g["coach"].yes() { "yes" } else { "no" }),
                    ("Termination", reason)] {
            pgn +=
                &format!("[{k} \"{}\"]\n",v.replace('\\',"\\\\").replace('"',"\\\""))
        }
        rec.set("pgn", format!("{pgn}\n{movetext}{result}\n"));
        let rated = rated(g);
        let row = one(c, "select * from play_bots where level=?", [lv])?;
        let before = if row.null() { lv as f64 } else { row["rating"].f() };
        let k = if row["games"].i() < 10 { 40. } else { 24. };
        let (score, col) =
            match res {
                "win" => (1., "wins"),
                "draw" => (0.5, "draws"),
                _ => (0., "losses"),
            };
        let after =
            round1((before +
                            k *
                                (score - puzzles::expected(before, lv as f64))).max(100.));
        if rated {
            c.execute("insert or ignore into play_bots(level,rating) values(?,?)",
                    [lv, lv])?;
            c.execute(&format!("update play_bots set rating=?,games=games+1,{col}={col}+1 where level=?"),
                    params![after,lv])?;
        }
        c.execute("insert into games values(?,?,'bot://play',?) on conflict(id) do update set json=excluded.json",
                params![id,ts as i64,dumps(&rec)])?;
        c.execute("insert into play_games values(?,?,?,?,?,?,?)",
                params![id,lv,res,rated,ts,rated.then_some(before),rated.then_some(after)])?;
        c.execute("delete from play_active where id=?", [&g["id"]])?;
        let mut out =
            finished(&one(c, "select * from play_games where id=?", [&id])?);
        out.set("reason", reason);
        out.set("hints", hints(g));
        for k in ["takebacks", "coach", "warn", "log"] { out.set(k, &g[k]) }
        log(c, "play_finished",
            obj!("level"=>lv,"result"=>res,"reason"=>reason,"rated"=>rated))?;
        Ok(out)
    }
    fn forfeit(&self, c: &Connection, g: &J) -> Db<Option<J>> {
        let w = g["color"].s() == "white";
        if rated(g) && g["moves"].arr().len() + usize::from(w) >= 4 &&
                !public(g)["status"]["over"].yes() {
            return self.finish(c, g, loss(w), "abandoned").map(Some)
        }
        Ok(None)
    }
    pub fn play(&self, c: &Connection, path: &str, b: &J, post: bool)
        -> Db<Reply> {
        let mut g =
            parsed(one(c,
                                "select json from play_active order by updated desc limit 1",
                                [])?["json"].s());
        if !post {
            return if path == "state" { state(c, &g) } else { not_found() }
        }
        let id = b["id"].s();
        let done =
            one(c, "select * from play_games where id=?",
                    [format!("bot-{id}")])?;
        if path == "start" {
            if !matches!(b,J::Dict(_)) { return bad("bad body") }
            let lv = b["level"].i();
            if !valid_id(id, 48) || !(400..=2400).contains(&lv) ||
                    lv % 200 != 0 {
                return bad("bad id or level")
            }
            let mut color = b["color"].s();
            let clock = b.get("clock").map_or("none", J::s);
            if !matches!(color,"white"|"black"|"random") ||
                        !matches!(clock,"none"|"10+0"|"15+10"|"30+0") ||
                    ["coach", "slow",
                                    "warn"].iter().any(|k|
                            !matches!(b.get(k),None|Some(J::Bool(_)))) {
                return bad("bad color, clock or flags")
            }
            if !matches!(b["replace"],J::Null|J::Bool(_)) {
                return bad("bad replace")
            }
            if g["id"].s() == id { return ok(obj!("active"=>public(&g))) }
            if !done.null() {
                return Ok(error(409, "that game id was already played"))
            }
            if !g.null() {
                if !b["replace"].yes() {
                    return Ok((409,
                                obj!("error"=>"there is an unfinished game","active"=>public(&g))))
                }
                self.forfeit(c, &g)?;
            }
            if color == "random" { color = ["white", "black"][pick(2)] }
            let s = secs(clock);
            let clocks = J::from((s > 0).then(|| vec![s*1000;2]));
            g =
                obj!("id"=>id,"level"=>lv,"color"=>color,"clock"=>clock,"coach"=>b["coach"].yes(),"slow"=>b["slow"].yes(),"warn"=>b["warn"].yes(),"moves"=>J::List(vec![]),"clocks"=>&clocks,"takebacks"=>0,"log"=>J::List(vec![]),"started"=>now(),"sclk"=>&clocks,"turn_ts"=>now(),"sclks"=>(s>0).then(||vec![clocks.clone()]));
            c.execute("delete from play_active", [])?;
            c.execute("insert into play_active values(?,?,?)",
                    params![id,dumps(&g),now()])?;
            log(c, "play_started",
                obj!("level"=>lv,"color"=>color,"clock"=>clock,"coach"=>&g["coach"],"slow"=>&g["slow"]))?;
            return ok(obj!("active"=>public(&g)))
        }
        if !valid_id(id, 48) { return bad("bad id") }
        if g["id"].s() != id {
            return if !done.null() {
                    ok(obj!("finished"=>finished(&done)))
                } else { Ok(error(404, "no such unfinished game")) }
        }
        let mut moves = g["moves"].arr().to_vec();
        let len = moves.len();
        let w = g["color"].s() == "white";
        let clocks = &b["clocks"];
        let timed = g["clock"].s() != "none";
        let clocks_ok =
            clocks.null() ||
                (timed && clocks.arr().len() == 2 &&
                        clocks.arr().iter().all(|x| x.within(0, 10800000)));
        let mut events = g["log"].arr().to_vec();
        let (p, count) = board(&g);
        let over = terminal(&p, count).is_some();
        match path {
            "move" => {
                let u = b["uci"].s();
                let by = b["by"].s();
                if !matches!(b["uci"],J::Str(_)) || !b["ply"].within(0, 800)
                            || !clocks_ok || !matches!(by,"user"|"bot") {
                    return bad("bad fields")
                }
                if b["ply"].i() != len as i64 {
                    return Ok((409,
                                obj!("error"=>"out of step","active"=>public(&g))))
                }
                if over { return Ok(error(409, "the game is over")) }
                let Some(m) = p.get(u) else { return bad("illegal move") };
                let user = p.w == w;
                if (by == "user") != user {
                    return bad(if user {
                                "it is not the bot's turn"
                            } else { "it is not your turn" })
                }
                let v = &b["verdict"];
                if !v.null() {
                    if !user || !g["coach"].yes() ||
                                !matches!(v["class"].s(),"good"|"inaccuracy"|"mistake"|"blunder")
                            ||
                            (!v["kind"].null() &&
                                    !matches!(v["kind"].s(),"hangs-piece"|"allows-mate"|"missed-mate"|"missed-capture"|"missed-threat"|"other"))
                        {
                        return bad("bad verdict")
                    }
                    if events.len() < 400 {
                        events.push(obj!("ply"=>len,"class"=>&v["class"],"kind"=>&v["kind"],"takeback"=>false));
                        g.set("log", events)
                    }
                }
                log(c, "play_move",
                    obj!("game"=>id,"ply"=>len,"by"=>by,"uci"=>u,"class"=>&v["class"]))?;
                if timed {
                    let (mut t, run) = clock(&g);
                    t[run] =
                        t[run].max(0) +
                            if g["clock"].s() == "15+10" { 10000 } else { 0 };
                    g.set("sclk", t.to_vec());
                    g.set("turn_ts", now());
                    let mut snaps = g["sclks"].arr().to_vec();
                    if snaps.len() == len + 1 {
                        snaps.push(t.to_vec().into());
                        g.set("sclks", snaps)
                    }
                }
                moves.push(u.into());
                g.set("moves", moves);
                if !clocks.null() { g.set("clocks", clocks) }
                if let Some((result, reason)) =
                        terminal(&p.apply(m), board(&g).1) {
                    return ok(obj!("finished"=>self.finish(c,&g,result,reason)?))
                }
            }
            "hint" => {
                if !b["level"].within(1, 3) { return bad("bad level") }
                let mut h = hints(&g);
                let k =
                    ["", "idea", "where", "move"][b["level"].i() as usize];
                h.set(k, h[k].i() + 1);
                g.set("hints", &h);
                log(c, "play_hint",
                    obj!("game"=>id,"level"=>&b["level"],"ply"=>len))?;
                save(c, &mut g)?;
                return ok(obj!("hints"=>h))
            }
            "takeback" => {
                if !b["plies"].within(1, 2.min(len as i64)) {
                    return bad("bad plies")
                }
                let keep = len - b["plies"].i() as usize;
                if keep.is_multiple_of(2) != w {
                    return bad("a takeback must give the move back to you")
                }
                for e in &mut events {
                    if e["ply"].i() >= keep as i64 { e.set("takeback", true) }
                }
                g.set("log", events);
                moves.truncate(keep);
                g.set("moves", moves);
                g.set("takebacks", g["takebacks"].i() + 1);
                log(c, "play_takeback",
                    obj!("game"=>id,"plies"=>&b["plies"],"coach"=>&g["coach"],"takebacks"=>&g["takebacks"]))?;
                let mut snaps = g["sclks"].arr().to_vec();
                if snaps.len() > keep {
                    snaps.truncate(keep + 1);
                    g.set("sclk", &snaps[keep]);
                    g.set("sclks", snaps)
                }
                g.set("turn_ts", now())
            }
            "abandon" => {
                let mut out = obj!("ok"=>true);
                if let Some(fin) = self.forfeit(c, &g)? {
                    out.set("finished", fin)
                } else {
                    c.execute("delete from play_active where id=?", [id])?;
                }
                return ok(out)
            }
            "draw" => {
                if over { return Ok(error(409, "the game is over")) }
                let (accept, msg) =
                    if count >= 2 {
                        (true,
                            "The same position has come up twice: a draw by repetition is coming anyway.")
                    } else if len < 60 {
                        (false,
                            "It is too early for a draw: the bot wants to play on until move 30.")
                    } else if (p.material(true) - p.material(false)).abs() > 1 {
                        (false, "The material is not level. The bot declines.")
                    } else {
                        (true,
                            "The material is level and the game is long: the bot accepts.")
                    };
                let mut out = obj!("accepted"=>accept,"message"=>msg);
                if accept {
                    out.set("finished",
                        self.finish(c, &g, DRAW, "draw agreed")?)
                }
                return ok(out)
            }
            "finish" => {
                let reason = b["reason"].s();
                if !matches!(reason,"resign"|"timeout-user"|"timeout-bot") ||
                        !clocks_ok {
                    return bad("bad reason")
                }
                let mut result = loss(w);
                let mut why = "resignation";
                if reason != "resign" {
                    if !timed || clocks.null() {
                        return bad("this game has no clock")
                    }
                    let loser = w == (reason == "timeout-user");
                    let idx = usize::from(!loser);
                    if clocks[idx].i() != 0 {
                        return bad("that clock has not run out")
                    }
                    let (t, run) = clock(&g);
                    if reason == "timeout-bot" && (run != idx || t[run] > 2500)
                        {
                        return bad("the bot's clock has not run out")
                    }
                    if len == 0 { return bad("no moves yet") }
                    why = "time";
                    let mine = p.pieces(!loser, b"pnbrq");
                    result =
                        if mine.is_empty() ||
                                (mine.len() == 1 && chess::value(p.b[mine[0]]) == 3 &&
                                        p.material(loser) == 0) {
                            DRAW
                        } else { loss(loser) }
                }
                if over { return Ok(error(409, "the game is over")) }
                return ok(obj!("finished"=>self.finish(c,&g,result,why)?))
            }
            _ => return not_found(),
        }
        save(c, &mut g)?;
        ok(obj!("active"=>public(&g)))
    }
}
