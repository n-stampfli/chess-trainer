use super::*;
use import::clean;

fn text(v: Option<&J>, k: &str, max: usize)
    -> Result<String, String> {
    let s =
        match v {
            Some(J::Str(s)) => s.trim(),
            None if k != "title" => "",
            _ => return Err(format!("{k} must be text")),
        };
    if k == "title" && s.is_empty() { return Err("title is empty".into()) }
    if s.chars().count() > max {
        return Err(format!("{k} is longer than {max} characters"))
    }
    if s.chars().any(|c| c < ' ') {
        return Err(format!("{k} has control characters"))
    }
    Ok(s.into())
}

fn validate(r: &J, id: &str) -> Result<J, String> {
    if !valid_id(id, 64) { return Err("bad line id".into()) }
    let side = r["side"].s();
    if !matches!(side,"white"|"black") {
        return Err("side must be white or black".into())
    }
    let kind = r.get("kind").map_or("main", J::s);
    if !matches!(kind,"main"|"deviation"|"trap") {
        return Err("bad kind".into())
    }
    let title = text(r.get("title"), "title", 90)?;
    let plan = text(r.get("plan"), "plan", 500)?;
    let moves = r["moves"].arr();
    if !(1..=40).contains(&moves.len()) {
        return Err("a line has 1 to 40 moves".into())
    }
    let mut p = Pos::start();
    let mut out = vec![];
    for (i, m) in moves.iter().enumerate() {
        let n = i + 1;
        if !matches!(m,J::Dict(_)) {
            return Err(format!("move {n} is not an object"))
        }
        let why = text(m.get("why"), "why", 300)?;
        let legal = p.legal();
        let mv =
            if m["uci"].null() {
                let s = m["san"].s();
                if s.is_empty() || s.chars().count() > 12 {
                    return Err(format!("move {n} has no move"))
                }
                legal.iter().copied().find(|&x|
                                clean(&p.san(x, &legal)) ==
                                    clean(s)).ok_or_else(||
                            format!("move {n} ({s}) is not legal here"))?
            } else {
                Move::parse(m["uci"].s()).filter(|x|
                                legal.contains(x)).ok_or_else(||
                            format!("move {n} is not legal"))?
            };
        out.push(obj!("uci"=>mv.text(),"san"=>p.san(mv,&legal),"why"=>why));
        p = p.apply(mv)
    }
    if side == "black" && out.len() < 2 {
        return Err("the line needs at least one move of yours".into())
    }
    Ok(obj!("id"=>id,"side"=>side,"kind"=>kind,"title"=>title,"plan"=>plan,"moves"=>out))
}

fn save(c: &Connection, l: &J, custom: bool) -> Db<usize> {
    c.execute("insert into openings_lines values(?,?,?,?,?,?,1,?,?,(select coalesce(max(pos),-1)+1 from openings_lines)) on conflict(id) do update set side=excluded.side,kind=excluded.kind,title=excluded.title,plan=excluded.plan,moves=excluded.moves,ts=excluded.ts",
        params![l["id"],l["side"],l["kind"],l["title"],l["plan"],dumps(&l["moves"]),custom,now()])
}

pub fn seed(c: &Connection) -> Db<()> {
    let raw =
        std::fs::read(configured_path("CHESS_REPERTOIRE",
                    "openings/repertoire.json")).unwrap();
    for l in loads(&raw).unwrap()["lines"].arr() {
        if one(c, "select 1 from openings_lines where id=?",
                        [&l["id"]])?.null() {
            save(c, &validate(l, l["id"].s()).unwrap(), false)?;
        }
    }
    Ok(())
}

struct Node {
    pos: Pos,
    key: String,
    side: String,
    mine: bool,
    lines: Vec<String>,
    path: Vec<J>,
    prev: Option<String>,
    moves: J,
}

pub struct Tree {
    lines: Vec<J>,
    nodes: Vec<Node>,
    index: HashMap<(String, String), usize>,
}

fn key_ok(s: &str) -> bool {
    s.len() == 16 &&
        s.bytes().all(|x| x.is_ascii_hexdigit() && !x.is_ascii_uppercase())
}

impl Tree {
    pub fn load(c: &Connection) -> Db<Self> {
        let mut tree =
            Self { lines: vec![], nodes: vec![], index: HashMap::new() };
        for mut l in rows(c, "select * from openings_lines order by pos", [])?
            {
            l.set("moves", parsed(l["moves"].s()));
            let id = l["id"].s().to_owned();
            let Ok(mut line) = validate(&l, &id) else { continue };
            line.set("active", l["active"].i() != 0);
            line.set("custom", l["custom"].i() != 0);
            tree.lines.push(line);
            if l["active"].i() == 0 { continue }
            let side = l["side"].s();
            let mut path = vec![];
            let mut prev = None;
            let mut p = Pos::start();
            for i in 0..=l["moves"].arr().len() {
                let key = p.key();
                let idx =
                    *tree.index.entry((side.into(),
                                    key.clone())).or_insert_with(||
                                {
                                    tree.nodes.push(Node {
                                            pos: p,
                                            key: card_id::key(side, &key),
                                            side: side.into(),
                                            mine: p.w == (side == "white"),
                                            lines: vec![],
                                            path: path.clone(),
                                            prev: prev.clone(),
                                            moves: obj!(),
                                        });
                                    tree.nodes.len() - 1
                                });
                let node = &mut tree.nodes[idx];
                if !node.lines.contains(&id) { node.lines.push(id.clone()) }
                let Some(m) = l["moves"].arr().get(i) else { break };
                let u = m["uci"].s();
                let mut mv =
                    node.moves.get(u).cloned().unwrap_or_else(||
                            obj!("san"=>&m["san"],"why"=>"","lines"=>J::List(vec![])));
                if mv["why"].s().is_empty() { mv.set("why", &m["why"]) }
                let mut ids = mv["lines"].arr().to_vec();
                if !ids.contains(&l["id"]) { ids.push(l["id"].clone()) }
                mv.set("lines", ids);
                node.moves.set(u, mv);
                path.push(obj!("uci"=>u,"san"=>&m["san"]));
                prev = Some(p.fen());
                p = p.apply(Move::parse(u).unwrap())
            }
        }
        Ok(tree)
    }
    fn find(&self, p: &Pos, side: &str) -> Option<&Node> {
        self.index.get(&(side.into(), p.key())).map(|&i| &self.nodes[i])
    }
    fn cards(&self) -> impl Iterator<Item = &Node> {
        self.nodes.iter().filter(|n| n.mine && !n.moves.fields().is_empty())
    }
    fn conflicts(&self) -> Vec<J> {
        self.cards().filter(|n|
                        n.moves.fields().len() >
                            1).map(|n|
                    obj!("fen"=>n.pos.fen(),"side"=>n.side.as_str(),"moves"=>n.moves.fields().iter().map(|(_,m)|&m["san"]).collect::<Vec<_>>(),"lines"=>n.lines.clone())).collect()
    }
    pub fn notes(&self, g: &J) -> Vec<J> {
        let side = g["color"].s();
        if g["sans"].arr().is_empty() { return vec![] }
        let mut pos = Pos::start();
        for (i, s) in g["sans"].arr().iter().take(40).enumerate() {
            let Some(n) = self.find(&pos, side) else { return vec![] };
            if n.moves.fields().is_empty() {
                return vec![obj!("text"=>format!("You played your prepared line to its end ({} moves).",i/2),"kind"=>"repertoire","href"=>"#/openings","link_text"=>"Openings")]
            }
            if let Some((u, _)) =
                    n.moves.fields().iter().find(|(_, m)|
                            clean(m["san"].s()) == clean(s.s())) {
                pos = pos.apply(Move::parse(u).unwrap());
                continue
            }
            if n.mine {
                let exp =
                    n.moves.fields().iter().take(3).map(|(_, m)|
                                    m["san"].s()).collect::<Vec<_>>().join(" or ");
                return vec![obj!("text"=>format!("You left YOUR repertoire on move {}: you played {}, your line plays {exp}.",i/2+1,s.s()),"kind"=>"repertoire","href"=>format!("#/openings/drill/{}",n.key),"link_text"=>"Drill this position")]
            }
            return vec![obj!("text"=>format!("Your opponent left your repertoire on move {} ({}): you were on your own from there.",i/2+1,s.s()),"kind"=>"repertoire","href"=>J::Null)]
        }
        vec![obj!("text"=>"You stayed inside your repertoire for the whole game.","kind"=>"repertoire","href"=>J::Null)]
    }
}

impl App {
    fn names(&self, path: &[J]) -> J {
        let g =
            obj!("sans"=>path.iter().map(|m|&m["san"]).collect::<Vec<_>>());
        let h = import::lookup(&self.book, &g).0;
        if h.null() { h } else { obj!("eco"=>&h["eco"],"name"=>&h["name"]) }
    }
    fn payload(&self, t: &Tree, n: &Node) -> J {
        let id = &n.lines[0];
        let title =
            t.lines.iter().find(|l| l["id"].s() == id).map(|l| &l["title"]);
        obj!("key"=>n.key.as_str(),"side"=>n.side.as_str(),"fen"=>n.pos.fen(),"path"=>n.path.clone(),"prev_fen"=>n.prev.clone(),"last"=>n.path.last().map(|m|&m["uci"]),"line"=>obj!("id"=>id.as_str(),"title"=>title),"opening"=>self.names(&n.path),"n_answers"=>n.moves.fields().len())
    }
    pub fn openings(&self, c: &Connection, path: &[&str], q: &J, b: &J,
        post: bool) -> Db<Reply> {
        if post && !matches!(b,J::Dict(_)) { return bad("bad body") }
        let id = b["id"].s();
        if post && path[0] == "line" {
            if path.len() > 1 {
                if !valid_id(id, 64) { return bad("bad body") }
                if path[1] == "delete" {
                    if c.execute("delete from openings_lines where id=? and custom=1",
                                    [id])? == 0 {
                        return Ok(error(404,
                                    "no such line of yours (default lines can only be turned off)"))
                    }
                    return ok(obj!("id"=>id))
                }
                if !matches!(b["active"],J::Bool(_)) {
                    return bad("bad body")
                }
                if c.execute("update openings_lines set active=? where id=?",
                                params![b["active"],id])? == 0 {
                    return Ok(error(404, "unknown line"))
                }
                return ok(obj!("id"=>id,"active"=>&b["active"],"conflicts"=>Tree::load(c)?.conflicts()))
            }
            let rep = &b["replaces"];
            if !rep.null() && !valid_id(rep.s(), 64) {
                return bad("bad replaces")
            }
            let lid =
                match &b["id"] {
                    J::Null => format!("my-{:010x}",draw()>>24),
                    J::Str(s) if s.starts_with("my-") => s.clone(),
                    J::Str(s) => format!("my-{s}"),
                    _ => return bad("bad line id"),
                };
            let l =
                match validate(b, &lid) {
                    Ok(x) => x,
                    Err(e) => return bad(&e),
                };
            let old =
                one(c, "select custom from openings_lines where id=?",
                        [&lid])?;
            if !old.null() && old["custom"].i() == 0 {
                return bad("a default line cannot be overwritten: save yours under a new id and turn the default off")
            }
            if !rep.null() &&
                    one(c, "select 1 from openings_lines where id=?",
                                [rep])?.null() {
                return Ok(error(404, "unknown line to replace"))
            }
            if old.null() &&
                    one(c,
                                        "select count(*) n from openings_lines where custom=1",
                                        [])?["n"].i() >= 200 {
                return bad("too many lines of your own (200): delete some first")
            }
            save(c, &l, true)?;
            if !rep.null() && rep.s() != lid {
                c.execute("update openings_lines set active=0 where id=?",
                        [rep])?;
            }
            log(c, "openings_line_saved",
                obj!("id"=>lid.as_str(),"replaces"=>rep))?;
            return ok(obj!("id"=>lid,"conflicts"=>Tree::load(c)?.conflicts()))
        }
        let tree = Tree::load(c)?;
        let states =
            rows(c, "select * from openings_cards",
                                [])?.into_iter().map(|r|
                        (r["key"].s().to_owned(), r)).collect::<HashMap<_, _>>();
        let missing =
            ||
                Ok(error(404,
                        "that position is not in your repertoire any more"));
        let side = q["side"].s();
        let now = now();
        let due =
            |n: &&Node|
                states.get(&n.key).is_some_and(|x| x["due"].f() <= now);
        match path {
            ["repertoire"] => {
                let mut lines = vec![];
                for l in &tree.lines {
                    let mut steps = vec![];
                    let mut keys = HashSet::new();
                    let mut p = Pos::start();
                    let mut opening = J::Null;
                    for (i, m) in l["moves"].arr().iter().enumerate() {
                        let side = l["side"].s();
                        let mine = p.w == (side == "white");
                        let n = tree.find(&p, side);
                        let u = m["uci"].s();
                        let why =
                            if m["why"].s().is_empty() {
                                n.map_or("", |x| x.moves[u]["why"].s())
                            } else { m["why"].s() };
                        let k =
                            n.filter(|_|
                                        mine && l["active"].yes()).map(|n| n.key.as_str());
                        if let Some(k) = k { keys.insert(k); }
                        p = p.apply(Move::parse(u).unwrap());
                        opening =
                            if i < 30 {
                                self.names(&l["moves"].arr()[..=i])
                            } else { J::Null };
                        steps.push(obj!("ply"=>i+1,"uci"=>u,"san"=>&m["san"],"why"=>why,"mine"=>mine,"fen"=>p.fen(),"opening"=>&opening,"key"=>k))
                    }
                    lines.push(obj!("id"=>&l["id"],"side"=>&l["side"],"kind"=>&l["kind"],"title"=>&l["title"],"plan"=>&l["plan"],"active"=>&l["active"],"custom"=>&l["custom"],"steps"=>steps,"opening"=>opening,"cards"=>keys.len(),"known"=>keys.iter().filter(|k|states.get(**k).is_some_and(|r|r["box"].i()>=1)).count()))
                }
                ok(obj!("lines"=>lines,"stats"=>obj!("cards"=>tree.cards().count(),"due"=>tree.cards().filter(due).count(),"new"=>tree.cards().filter(|n|!states.contains_key(&n.key)).count(),"learned"=>tree.cards().filter(|n|states.get(&n.key).is_some_and(|s|s["box"].i()>=3)).count()),"conflicts"=>tree.conflicts()))
            }
            ["repertoire-move"] => {
                if !matches!(side,"white"|"black") {
                    return bad("side=white|black is required")
                }
                let f = q["fen"].s();
                if f.is_empty() || f.len() > 100 { return bad("bad fen") }
                let p =
                    match Pos::parse(f) {
                        Ok(p) => p,
                        Err(e) => return bad(&format!("bad fen: {e}")),
                    };
                let (mut mine, mut replies) = (vec![], vec![]);
                if let Some(n) = tree.find(&p, side) {
                    for (u, m) in n.moves.fields() {
                        (if n.mine {
                                    &mut mine
                                } else {
                                    &mut replies
                                }).push(obj!("uci"=>u.as_str(),"san"=>&m["san"],"why"=>&m["why"],"lines"=>&m["lines"],"side"=>side))
                    }
                }
                replies.sort_by_key(|e|
                        std::cmp::Reverse(e["lines"].arr().len()));
                ok(obj!("known"=>!mine.is_empty()||!replies.is_empty(),"mine"=>mine,"replies"=>replies,"fen"=>f))
            }
            ["drill"] => {
                let Ok(n) =
                    q.get("n").map_or("10",
                                J::s).trim().parse::<i64>() else { return bad("bad n") };
                if !matches!(side,""|"white"|"black") {
                    return bad("bad side")
                }
                let cards =
                    tree.cards().filter(|x|
                                side.is_empty() || x.side == side).collect::<Vec<_>>();
                let n = (n.clamp(1, 30) as usize).min(cards.len());
                let mut selected =
                    cards.iter().copied().filter(due).collect::<Vec<_>>();
                let count = selected.len();
                if q["any"].s() == "1" {
                    selected = Rng::new(draw()).sample(&cards, n)
                } else {
                    selected.sort_by(|a, b|
                            states[&a.key]["due"].f().total_cmp(&states[&b.key]["due"].f()));
                    selected.extend(cards.iter().copied().filter(|x|
                                    !states.contains_key(&x.key)).take(5));
                    selected.truncate(n)
                }
                ok(obj!("cards"=>selected.iter().map(|n|self.payload(&tree,n)).collect::<Vec<_>>(),"due"=>count,"total"=>cards.len()))
            }
            ["card", k] if key_ok(k) => {
                let Some(n) =
                    tree.cards().find(|n|
                            n.key == *k) else { return missing() };
                ok(obj!("cards"=>vec![self.payload(&tree,n)],"due"=>0,"total"=>1))
            }
            ["answer"] if post => {
                let (k, u, aid) =
                    (b["key"].s(), b["move"].s(), &b["attempt_id"]);
                if !key_ok(k) { return bad("bad key") }
                if !uci(u) { return bad("bad move") }
                if !aid.null() && !valid_id(aid.s(), 64) {
                    return bad("bad attempt_id")
                }
                let Some(n) =
                    tree.cards().find(|x| x.key == k) else { return missing() };
                let Some(m) =
                    n.pos.get(u) else { return bad("illegal move") };
                let correct = n.moves.get(u).is_some();
                let mut out =
                    obj!("correct"=>correct,"played"=>obj!("uci"=>u,"san"=>n.pos.san(m,&n.pos.legal())),"expected"=>n.moves.fields().iter().map(|(u,m)|obj!("uci"=>u.as_str(),"san"=>&m["san"],"why"=>&m["why"])).collect::<Vec<_>>());
                let s = states.get(k).unwrap_or(&J::Null);
                let mut bx = s["box"].i();
                let mut next = s["due"].f();
                if !one(c, "select 1 from openings_log where attempt_id=?",
                                    [aid])?.null() {
                    out.set("repeated", true);
                    out.set("box", bx);
                    return ok(out)
                }
                if next <= now {
                    bx = if correct { (bx + 1).min(5) } else { 0 };
                    next =
                        now +
                            [60., 86400., 259200., 604800., 1209600.,
                                        2592000.][bx as usize];
                    c.execute("insert or replace into openings_cards values(?,?,?,?,?,?)",
                            params![k,bx,next,now,s["fails"].i()+i64::from(!correct),s["seen"].i()+1])?;
                }
                c.execute("insert into openings_log(ts,key,move,correct,attempt_id) values(?,?,?,?,?)",
                        params![now,k,u,correct,aid])?;
                out.set("box", bx);
                out.set("due_in", (next - now).max(0.) as i64);
                log(c, "openings_answer", obj!("key"=>k,"correct"=>correct))?;
                ok(out)
            }
            _ => not_found(),
        }
    }
}
