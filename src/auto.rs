use super::*;

pub fn create(c: &Connection, g: &J, e: &J) -> Db<()> {
    let id = g["id"].s();
    let s = &g["sans"];
    let Some(rep) = chess::replay(g, e) else { return Ok(()) };
    for (i, (p, m)) in rep.iter().enumerate() {
        if import::clean(&p.san(*m, &p.legal())) != import::clean(s[i].s()) {
            return Ok(())
        }
    }
    let me = g["color"].s();
    let mine = games::review(e, s, me);
    let theirs =
        games::review(e, s, if me == "white" { "black" } else { "white" });
    let bad = |x: &J| matches!(x["class"].s(),"mistake"|"blunder");
    let mut list =
        mine["moves"].arr().iter().filter(|m|
                    bad(m) && m["ply"].i() > 0 && m["best"] != m["played"] &&
                        rep[m["ply"].i() as
                                            usize].0.get(m["best"].s()).is_some()).collect::<Vec<_>>();
    list.sort_by_key(|m| -m["loss"].i());
    let mut made = 0;
    for m in list.into_iter().take(8) {
        let i = m["ply"].i();
        let (p, last) = rep[i as usize - 1];
        let kind =
            if theirs["moves"].arr().iter().any(|x|
                        x["ply"].i() == i - 1 && bad(x)) {
                "punish"
            } else { "mistake" };
        let moves = J::from(vec![last.text(),m["best"].s().to_owned()]);
        if games::add(c, id, i, &p.fen(), &moves, kind)?.1 { made += 1 }
    }
    if made > 0 { log(c, "autopuzzles_created", obj!("game"=>id,"n"=>made))? }
    Ok(())
}

impl App {
    pub fn auto(&self, c: &Connection, k: &str, q: &J, b: &J, post: bool)
        -> Db<Reply> {
        match k {
            "pending" => {
                let Ok(n) =
                    q.get("limit").map_or("3",
                                J::s).trim().parse::<i64>() else {
                        return bad("bad limit")
                    };
                let enabled = setting("CHESS_AUTO_ANALYSIS", "1") != "0";
                let recent =
                    one(c, "select count(*) n from analyses where created>?",
                                    [now() - 3600.])?["n"].i();
                let left = (12 - recent).max(0);
                let todo =
                    rows(c,
                            "select json from (select id,json from games order by end_time desc,id limit 300) where id not in (select game_id from analyses) and id not in (select game_id from autopuzzles_failed where fails>=2)",
                            [])?;
                let games =
                    todo.iter().take(if enabled {
                                    n.clamp(1, 5).min(left) as usize
                                } else {
                                    0
                                }).map(|r|
                                {
                                    let g = parsed(r["json"].s());
                                    obj!("id"=>&g["id"],"plies"=>g["sans"].arr().len(),"opponent"=>&g["opponent"],"source"=>g.get("source").map_or("chess.com",J::s))
                                }).collect::<Vec<_>>();
                ok(obj!("enabled"=>enabled,"throttled"=>left==0,"games"=>games,"remaining"=>todo.len(),"skipped"=>one(c,"select count(*) n from autopuzzles_failed where fails>=2",[])?["n"].i(),"depth"=>self.depth.min(10)))
            }
            "failed" if post => {
                let id = b["id"].s();
                if !valid_id(id, 64) || games::game(c, id)?.null() {
                    return bad("unknown game")
                }
                c.execute("insert into autopuzzles_failed values(?,1,?) on conflict(game_id) do update set fails=fails+1,last=excluded.last",
                        params![id,now()])?;
                ok(one(c,
                            "select fails from autopuzzles_failed where game_id=?",
                            [id])?)
            }
            "stats" => {
                let rows =
                    rows(c,
                            "select kind,fails,due from user_puzzles left join autopuzzles_sr on puzzle_id='u'||id order by id",
                            [])?;
                let mut by = obj!();
                let (mut due, mut missed) = (0, 0);
                for r in &rows {
                    let k = r["kind"].s();
                    by.set(k, by[k].i() + 1);
                    if r["fails"].i() > 0 {
                        missed += 1;
                        if r["due"].f() <= now() { due += 1 }
                    }
                }
                ok(obj!("queued"=>rows.len(),"by_kind"=>by,"due_again"=>due,"missed_before"=>missed))
            }
            _ => not_found(),
        }
    }
}
