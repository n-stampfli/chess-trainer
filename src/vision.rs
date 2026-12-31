use super::*;

pub fn route(c: &Connection, k: &str, b: &J, post: bool)
    -> Db<Reply> {
    if k == "stats" {
        let r =
            rows(c,
                    "select ts,mode,side,help,secs,score,wrong from vision_rounds where secs=30 order by id desc limit 300",
                    [])?;
        let mut best = obj!();
        for x in &r {
            let key = format!("{}-{}",x["mode"].s(),x["side"].s());
            best.set(&key, best[&*key].i().max(x["score"].i()))
        }
        return ok(obj!("best"=>best,"recent"=>r.iter().take(40).rev().collect::<Vec<_>>(),"rounds"=>r.len()))
    }
    if !post { return not_found() }
    if !matches!(b,J::Dict(_)) { return bad("bad body") }
    let (mode, side, aid) = (b["mode"].s(), b["side"].s(), &b["attempt_id"]);
    if !matches!(mode,"find"|"name") || !matches!(side,"white"|"black") {
        return bad("bad mode or side")
    }
    if !matches!(b["help"],J::Bool(_)) { return bad("bad help") }
    if ["secs", "score", "wrong"].iter().any(|k| !matches!(b[*k],J::Int(_))) {
        return bad("bad numbers")
    }
    if !b["secs"].within(3, 120) || !b["score"].within(0, 300) ||
            !b["wrong"].within(0, 300) {
        return bad("numbers out of range")
    }
    if !aid.null() && !valid_id(aid.s(), 64) { return bad("bad attempt_id") }
    let repeated =
        !one(c, "select 1 from vision_rounds where attempt_id=?",
                        [aid])?.null();
    let old =
        one(c,
                        "select max(score) b from vision_rounds where mode=? and side=? and secs=30",
                        [mode, side])?["b"].i();
    if !repeated {
        c.execute("insert into vision_rounds(ts,mode,side,help,secs,score,wrong,attempt_id) values(?,?,?,?,?,?,?,?)",
                params![now(),mode,side,b["help"],b["secs"],b["score"],b["wrong"],aid])?;
        log(c, "vision_round",
            obj!("mode"=>mode,"side"=>side,"help"=>&b["help"],"secs"=>&b["secs"],"score"=>&b["score"],"wrong"=>&b["wrong"],"attempt_id"=>aid))?
    }
    let new = !repeated && b["secs"].i() == 30 && b["score"].i() > old;
    ok(obj!("best"=>if
            new{b["score"].i()}else{old},"new_best"=>new,"repeated"=>repeated))
}
