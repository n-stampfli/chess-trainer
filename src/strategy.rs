use super::*;
use chess::*;
pub const ORDER: [&str; 10] =
    ["save_loose", "win_loose", "attack_pinned", "develop", "castle",
            "attack_king", "trade_ahead", "open_file", "passed_pawn",
            "worst_piece"];

pub fn home(p: &Pos, w: bool) -> Vec<usize> {
    [1, 2, 5,
                            6].into_iter().map(|i|
                    if w {
                        i
                    } else {
                        i + 56
                    }).filter(|&i|
                p.b[i] ==
                    piece(if matches!(i%8,1|6) { b'N' } else { b'B' },
                        w)).collect()
}

fn castled(p: &Pos, w: bool) -> bool {
    let i = p.king(w);
    i / 8 == if w { 0 } else { 7 } && matches!(i%8,0..=2|6..=7)
}

pub fn loose(p: &Pos, w: bool) -> Vec<(usize, usize)> {
    let mut out = vec![];
    for i in p.pieces(w, b"pnbrq") {
        if let Some(a) =
                    p.attackers(i,
                                    !w).into_iter().filter(|&a|
                                {
                                    if a != p.king(!w) { return true }
                                    let mut b = *p;
                                    b.b[i] = p.b[a];
                                    b.b[a] = 0;
                                    !b.attacked(i, w)
                                }).min_by_key(|&a| value(p.b[a])) &&
                (!p.attacked(i, w) || value(p.b[a]) < value(p.b[i])) {
            out.push((i, a))
        }
    }
    out.sort_by_key(|&(i, _)| -value(p.b[i]));
    out
}

fn pins(p: &Pos, w: bool) -> Vec<(usize, usize)> {
    let mut out = vec![];
    for (k, &d) in RAYS.iter().enumerate() {
        let mut at = p.king(w);
        let mut first = None;
        while let Some(i) = offset(at, d) {
            at = i;
            let c = p.b[i];
            if c == 0 { continue }
            if let Some(f) = first {
                if c == piece(b'Q', !w) ||
                        c == piece(if k < 4 { b'R' } else { b'B' }, !w) {
                    out.push((f, i))
                }
                break
            }
            if c.is_ascii_uppercase() != w { break }
            first = Some(i)
        }
    }
    out
}

fn mobility(p: &Pos, i: usize) -> usize {
    let c = p.b[i].to_ascii_lowercase();
    let mut n = 0;
    let w = p.w;
    for &d in match c { b'n' => KN, b'b' => &RAYS[4..], _ => &RAYS[..4], } {
        let mut at = i;
        while let Some(j) = offset(at, d) {
            if (p.b[j] == 0 || p.b[j].is_ascii_uppercase() != w) &&
                    ![-1,
                                        1].iter().any(|&f|
                                offset(j,
                                        (if w { 1 } else { -1 },
                                            f)).is_some_and(|a| p.b[a] == piece(b'P', !w))) {
                n += 1
            }
            if c == b'n' || p.b[j] != 0 { break }
            at = j
        }
    }
    n
}

fn count(p: &Pos) -> usize { p.b.iter().filter(|&&x| value(x) > 1).count() }

fn describe(p: &Pos, i: usize) -> String {
    format!("{} on {}",label(p.b[i]),name(i))
}

fn develop(p: &Pos, v: &[usize]) -> String {
    format!("Finish development: bring out your {}",v.iter().map(|&i|describe(p,i)).collect::<Vec<_>>().join(" and "))
}

fn file(i: usize) -> char { (b'a' + (i % 8) as u8) as char }

fn open(p: &Pos, i: usize) -> bool {
    (0..8).all(|r| !p.b[8 * r + i].eq_ignore_ascii_case(&b'P'))
}

fn rank(i: usize, w: bool) -> usize { if w { i / 8 + 1 } else { 8 - i / 8 } }

fn passed(p: &Pos, i: usize) -> bool {
    rank(i, p.w) >= 5 &&
        !p.pieces(!p.w,
                        b"p").iter().any(|&j|
                    rank(j, p.w) > rank(i, p.w) && (j % 8).abs_diff(i % 8) <= 1)
}

fn biggest(p: &Pos) -> Option<usize> {
    p.pieces(p.w, b"qrbn").into_iter().min_by_key(|&i| -value(p.b[i]))
}

fn ahead(p: &Pos) -> i64 { p.material(p.w) - p.material(!p.w) }

fn fact(text: String, why: String, v: &[usize]) -> J {
    obj!("text"=>text,"why"=>why,"squares"=>v.iter().copied().map(name).collect::<Vec<_>>())
}

pub fn facts(p: &Pos) -> J {
    let w = p.w;
    let mut out = obj!();
    let legal = p.legal();
    let nonpawn = |(i, _): &(usize, usize)| value(p.b[*i]) > 1;
    if !p.check() {
        if let Some((i, a)) = loose(p, w).into_iter().find(nonpawn) {
            let x = describe(p, i);
            out.set(ORDER[0],
                fact(format!("Save your {x}"),
                    format!("Your {x} is attacked by the {} and is not safe there. Look after it before anything else.",describe(p,a)),
                    &[i, a]))
        }
        for (i, _) in loose(p, !w).into_iter().filter(nonpawn) {
            if let Some(a) =
                    p.attackers(i,
                                    w).into_iter().filter(|&a|
                                legal.contains(&Move(a, i,
                                            0))).min_by_key(|&a| value(p.b[a])) {
                let x = describe(p, i);
                out.set(ORDER[1],
                    fact(format!("Win the loose {x}"),
                        format!("The {x} is attacked by your {} and {}. Take it.",describe(p,a),if
                            !p.attacked(i,!w){"nothing defends it"}else{"it is worth more than your attacker"}),
                        &[i, a]));
                break
            }
        }
    }
    if let Some((i, a)) = pins(p, !w).into_iter().find(nonpawn) {
        let x = describe(p, i);
        out.set(ORDER[2],
            fact(format!("Attack the pinned {x}"),
                format!("The {x} is pinned to its king by your {}, so it cannot run away. Add attackers to it.",describe(p,a)),
                &[i, a]))
    }
    let h = home(p, w);
    if h.len() >= 2 {
        out.set(ORDER[3],
            fact(develop(p, &h),
                format!("{} of your minor pieces are still on their starting squares ({}). Pieces that never moved cannot help.",h.len(),h.iter().copied().map(name).collect::<Vec<_>>().join(", ")),
                &h))
    }
    let k = p.king(w);
    if legal.iter().any(|m| m.0 == k && k.abs_diff(m.1) == 2) {
        out.set(ORDER[4],
            fact(format!("Castle: tuck your king on {} away",name(k)),
                "Your king is still in the middle and castling is possible now. It also brings a rook into the game.".into(),
                &[k]))
    }
    let k = p.king(!w);
    if rank(k, !w) == 1 && (3..=5).contains(&(k % 8)) && p.full >= 6 &&
            !p.pieces(w, b"rq").is_empty() {
        out.set(ORDER[5],
            fact(format!("Open the {}-file at their king on {}",file(k),name(k)),
                format!("Their king is still on {}, in the middle. Open lines at it (a pawn break, a rook on the file) before it hides.",name(k)),
                &[k]))
    }
    if ahead(p) >= 3 && count(p) >= 6 && let Some(i) = biggest(p) && i != 0 {
        out.set(ORDER[6],
            fact(format!("Trade pieces: you are ahead (start with your {})",describe(p,i)),
                format!("You have {} points more material. Each trade makes that lead count for more.",ahead(p)),
                &[i]))
    }
    let rooks = p.pieces(w, b"r");
    if !rooks.is_empty() && !rooks.iter().any(|i| open(p, i % 8)) &&
            let Some(f) = (0..8).find(|&i| open(p, i)) {
        let f = file(f);
        out.set(ORDER[7],
            fact(format!("Put the rook on {} on the open {f}-file",name(rooks[0])),
                format!("The {f}-file has no pawns on it and none of your rooks is there. Rooks work best on open files."),
                &rooks[..1]))
    }
    if let Some(i) =
            p.pieces(w,
                            b"p").into_iter().filter(|&i|
                        passed(p, i)).min_by_key(|&i| 8 - rank(i, w)) {
        let s = name(i);
        out.set(ORDER[8],
            fact(format!("Push the passed pawn on {s}"),
                format!("No enemy pawn is in front of the pawn on {s} on its file or the next ones, so no pawn can stop it (pieces still can), and it is already on rank {}. Support it and push.",rank(i,w)),
                &[i]))
    }
    let mut cand =
        p.pieces(w,
                        b"nbr").into_iter().map(|i|
                    (mobility(p, i), i)).collect::<Vec<_>>();
    cand.sort();
    if let Some(&(m, i)) = cand.first() && m <= 3 &&
            cand.get(1).is_none_or(|x| x.0 != m) {
        let x = describe(p, i);
        out.set(ORDER[9],
            fact(format!("Bring your {x} into play"),
                format!("Your {x} has only {m} square{} to go to (squares an enemy pawn attacks do not count; pins are ignored): it is your worst knight, bishop or rook. Find it a better square.",if
                    m==1{""}else{"s"}), &[i]))
    }
    out
}

fn pick(v: Vec<usize>, r: &mut Rng) -> Option<usize> {
    (!v.is_empty()).then(|| v[r.pick(v.len())])
}

fn wrong(p: &Pos, k: usize, r: &mut Rng) -> Option<String> {
    let w = p.w;
    Some(match k {
            1 | 2 => {
                let exclude = if k == 1 { loose(p, !w) } else { pins(p, !w) };
                let mut v = p.pieces(!w, b"nbrq");
                v.retain(|i| !exclude.iter().any(|x| x.0 == *i));
                format!("{} {}",if
                    k==1{"Win the loose"}else{"Attack the pinned"},describe(p,pick(v,r)?))
            }
            3 => {
                let h = home(p, w);
                let mut v = p.pieces(w, b"nb");
                v.retain(|i| !h.contains(i));
                if v.is_empty() { return None }
                let mut a = r.sample(&v, 2.min(v.len()));
                a.sort_by_key(|&i| name(i));
                develop(p, &a)
            }
            4 => format!("Castle: tuck your king on {} away",name(p.king(w))),
            5 =>
                format!("Open the {}-file at their king on {}",file(p.king(!w)),name(p.king(!w))),
            6 =>
                format!("Trade pieces: you are ahead (start with your {})",describe(p,biggest(p)?)),
            7 => {
                let files =
                    (0..8).filter(|&i| !open(p, i)).collect::<Vec<_>>();
                if files.is_empty() { return None }
                format!("Put the rook on {} on the open {}-file",name(pick(p.pieces(w,b"r"),r)?),file(pick(files,r)?))
            }
            8 =>
                format!("Push the passed pawn on {}",name(pick(p.pieces(w,b"p").into_iter().filter(|&i|!passed(p,i)).collect(),r)?)),
            _ =>
                format!("Bring your {} into play",describe(p,pick(p.pieces(w,b"nbr"),r)?)),
        })
}

pub fn choices(p: &Pos, r: &mut Rng) -> Option<(String, J)> {
    if count(p) < 6 || p.check() || p.legal().len() < 8 { return None }
    let f = facts(p);
    let (id, v) = f.fields().first()?;
    let mut pool =
        (1..10).filter(|&i|
                    f[ORDER[i]].null() &&
                        match i {
                            4 => !castled(p, p.w),
                            5 => castled(p, !p.w),
                            6 => ahead(p).abs() < 3,
                            _ => true,
                        }).collect::<Vec<_>>();
    r.shuffle(&mut pool);
    let mut items = vec![obj!("id"=>id.as_str(),"text"=>&v["text"])];
    for i in pool {
        if let Some(s) = wrong(p, i, r) {
            items.push(obj!("id"=>ORDER[i],"text"=>s));
            if items.len() == 3 {
                r.shuffle(&mut items);
                return Some((id.clone(), items.into()))
            }
        }
    }
    None
}
