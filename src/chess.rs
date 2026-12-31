use super::*;
pub const START: &str =
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
pub const KN: &[(i32, i32)] =
    &[(1, 2), (2, 1), (-1, 2), (-2, 1), (1, -2), (2, -1), (-1, -2), (-2, -1)];
pub const KING: &[(i32, i32)] =
    &[(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)];
pub const RAYS: &[(i32, i32)] =
    &[(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)];

pub fn offset(i: usize, (r, f): (i32, i32)) -> Option<usize> {
    let (r, f) = (i as i32 / 8 + r, i as i32 % 8 + f);
    ((0..8).contains(&r) &&
                (0..8).contains(&f)).then_some((r * 8 + f) as usize)
}

pub fn name(i: usize) -> String {
    format!("{}{}",(b'a'+(i%8)as u8)as char,i/8+1)
}

pub fn sq(s: &str) -> usize {
    let b = s.as_bytes();
    (b[0] - b'a') as usize + 8 * (b[1] - b'1') as usize
}

pub fn piece(c: u8, w: bool) -> u8 {
    if w { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() }
}
#[derive(Clone,Copy,Debug,PartialEq)]
pub struct Pos {
    pub b: [u8; 64],
    pub w: bool,
    castle: u8,
    pub ep: usize,
    pub half: usize,
    pub full: usize,
}
#[derive(Clone,Copy,PartialEq,Debug)]
pub struct Move(pub usize, pub usize, pub u8);

impl Move {
    pub fn text(self) -> String {
        let mut u = name(self.0) + &name(self.1);
        if self.2 != 0 { u.push(self.2 as char) }
        u
    }
    pub fn parse(s: &str) -> Option<Self> {
        uci(s).then(||
                Self(sq(s), sq(&s[2..]),
                    s.as_bytes().get(4).copied().unwrap_or(0)))
    }
}

impl Pos {
    pub fn start() -> Self { Self::parse(START).unwrap() }
    pub fn parse(f: &str) -> Result<Self, &'static str> {
        let a = f.split(' ').collect::<Vec<_>>();
        if a.len() != 6 || a.contains(&"") {
            return Err("FEN must have 6 single-space separated fields")
        }
        let mut p =
            Self {
                b: [0; 64],
                w: a[1] == "w",
                castle: 0,
                ep: 64,
                half: 0,
                full: 1,
            };
        let ranks = a[0].split('/').collect::<Vec<_>>();
        if ranks.len() != 8 { return Err("FEN needs 8 ranks") }
        for (i, s) in ranks.iter().enumerate() {
            let mut file = 0;
            let mut digit = false;
            for c in s.bytes() {
                if (b'1'..=b'8').contains(&c) {
                    if digit { return Err("adjacent digits in FEN rank") }
                    file += usize::from(c - b'0');
                    digit = true
                } else if b"pnbrqkPNBRQK".contains(&c) {
                    if file >= 8 { return Err("rank too long") }
                    p.b[8 * (7 - i) + file] = c;
                    file += 1;
                    digit = false
                } else { return Err("bad character in FEN placement") }
                if file > 8 { return Err("rank too long") }
            }
            if file != 8 { return Err("rank does not have 8 squares") }
        }
        for c in b"Kk" {
            if p.b.iter().filter(|x| *x == c).count() != 1 {
                return Err("each side needs exactly one king")
            }
        }
        for c in b"Pp" {
            if p.b.iter().filter(|x| *x == c).count() > 8 {
                return Err("too many pawns")
            }
        }
        if p.b[..8].iter().chain(&p.b[56..]).any(|x| b"Pp".contains(x)) {
            return Err("pawn on first or last rank")
        }
        if !matches!(a[1],"w"|"b") { return Err("bad side to move") }
        if a[2] != "-" {
            for c in a[2].bytes() {
                let i =
                    b"KQkq".iter().position(|x|
                                    *x == c).ok_or("bad castling field")?;
                if p.castle & (1 << i) != 0 {
                    return Err("bad castling field")
                }
                p.castle |= 1 << i;
            }
            for i in 0..4 {
                if p.castle & (1 << i) != 0 &&
                        (p.b[if i < 2 { 4 } else { 60 }] != piece(b'K', i < 2) ||
                                p.b[[7, 0, 63, 56][i]] != piece(b'R', i < 2)) {
                    return Err("castling right without king/rook on home square")
                }
            }
        }
        if a[3] != "-" {
            if !matches!(a[3].as_bytes(),[b'a'..=b'h',b'3'|b'6']) {
                return Err("bad en-passant square")
            }
            p.ep = sq(a[3]);
            if (p.ep >= 40) != p.w {
                return Err("en-passant rank inconsistent with side to move")
            }
            if p.b[p.ep] != 0 ||
                        p.b[if p.w { p.ep - 8 } else { p.ep + 8 }] !=
                            piece(b'P', !p.w) ||
                    p.b[if p.w { p.ep + 8 } else { p.ep - 8 }] != 0 {
                return Err("en-passant square inconsistent with board")
            }
        }
        let num =
            |s: &str|
                !s.starts_with('0') && s.bytes().all(|x| x.is_ascii_digit());
        if a[4] != "0" && !num(a[4]) { return Err("bad halfmove clock") }
        if !num(a[5]) { return Err("bad fullmove number") }
        p.half = a[4].parse().unwrap_or(151);
        p.full = a[5].parse().unwrap_or(10000);
        if p.half > 150 { return Err("halfmove clock out of range") }
        if p.full > 9999 { return Err("fullmove number out of range") }
        if p.attacked(p.king(!p.w), p.w) {
            return Err("side not to move is in check")
        }
        Ok(p)
    }
    pub fn king(&self, w: bool) -> usize {
        self.b.iter().position(|x| *x == piece(b'K', w)).unwrap_or(64)
    }
    pub fn attacked(&self, i: usize, w: bool) -> bool {
        for f in [-1, 1] {
            if offset(i,
                        (if w { -1 } else { 1 },
                            f)).is_some_and(|j| self.b[j] == piece(b'P', w)) {
                return true
            }
        }
        for &d in KN {
            if offset(i, d).is_some_and(|j| self.b[j] == piece(b'N', w)) {
                return true
            }
        }
        for (k, &d) in RAYS.iter().enumerate() {
            let mut at = i;
            while let Some(j) = offset(at, d) {
                let c = self.b[j];
                if c != 0 {
                    if c == piece(b'Q', w) ||
                                c == piece(if k < 4 { b'R' } else { b'B' }, w) ||
                            (at == i && c == piece(b'K', w)) {
                        return true
                    }
                    break
                }
                at = j
            }
        }
        false
    }
    pub fn check(&self) -> bool { self.attacked(self.king(self.w), !self.w) }
    pub fn apply(&self, Move(f, t, promo): Move) -> Self {
        let mut n = *self;
        let c = n.b[f];
        n.b[f] = 0;
        n.w = !self.w;
        n.ep = 64;
        n.half += 1;
        n.full += usize::from(!self.w);
        if self.b[t] != 0 { n.half = 0 }
        if c.eq_ignore_ascii_case(&b'P') {
            n.half = 0;
            if t == self.ep { n.b[f / 8 * 8 + t % 8] = 0 }
            if f.abs_diff(t) == 16 { n.ep = (f + t) / 2 }
        }
        if c.eq_ignore_ascii_case(&b'K') && f.abs_diff(t) == 2 {
            if t > f {
                n.b.swap(f + 1, f + 3)
            } else { n.b.swap(f - 1, f - 4) }
        }
        n.b[t] = if promo == 0 { c } else { piece(promo, self.w) };
        for i in [f, t] {
            n.castle &=
                !match i {
                        0 => 2,
                        4 => 3,
                        7 => 1,
                        56 => 8,
                        60 => 12,
                        63 => 4,
                        _ => 0,
                    }
        }
        n
    }
    pub fn legal(&self) -> Vec<Move> {
        let mut v = Vec::with_capacity(40);
        let w = self.w;
        let king = self.king(w);
        for (f, &c) in self.b.iter().enumerate() {
            if c == 0 || c.is_ascii_uppercase() != w { continue }
            let u = c.to_ascii_uppercase();
            let mut add =
                |t: usize|
                    {
                        let q = self.b[t];
                        if q == 0 || q.is_ascii_uppercase() != w {
                            let m = Move(f, t, 0);
                            if !self.apply(m).attacked(if f == king { t } else { king },
                                        !w) {
                                if u == b'P' && !(8..56).contains(&t) {
                                    for &p in b"qrbn" { v.push(Move(f, t, p)) }
                                } else { v.push(m) }
                            }
                        }
                    };
            match u {
                b'P' => {
                    let r = if w { 1 } else { -1 };
                    if let Some(j) = offset(f, (r, 0)) && self.b[j] == 0 {
                        add(j);
                        if f / 8 == if w { 1 } else { 6 } &&
                                    let Some(k) = offset(j, (r, 0)) && self.b[k] == 0 {
                            add(k)
                        }
                    }
                    for d in [-1, 1] {
                        if let Some(t) = offset(f, (r, d)) &&
                                (self.b[t] != 0 || t == self.ep) {
                            add(t)
                        }
                    }
                }
                b'N' | b'K' =>
                    for &d in if u == b'N' { KN } else { KING } {
                        if let Some(t) = offset(f, d) { add(t) }
                    },
                _ =>
                    for &d in
                        match u {
                            b'R' => &RAYS[..4],
                            b'B' => &RAYS[4..],
                            _ => RAYS,
                        } {
                        let mut at = f;
                        while let Some(t) = offset(at, d) {
                            add(t);
                            if self.b[t] != 0 { break }
                            at = t
                        }
                    },
            }
        }
        let rights = if w { self.castle & 3 } else { self.castle >> 2 };
        if rights != 0 && !self.check() {
            for (bit, t, m, extra) in
                [(1, king + 2, king + 1, true),
                        (2, king - 2, king - 1, self.b[king - 3] == 0)] {
                if rights & bit != 0 && extra && self.b[t] == 0 &&
                                self.b[m] == 0 && !self.attacked(t, !w) &&
                        !self.attacked(m, !w) {
                    v.push(Move(king, t, 0))
                }
            }
        }
        v
    }
    pub fn get(&self, s: &str) -> Option<Move> {
        Move::parse(s).filter(|m| self.legal().contains(m))
    }
    pub fn san(&self, m: Move, legal: &[Move]) -> String {
        let Move(f, t, p) = m;
        let c = self.b[f];
        let u = c.to_ascii_uppercase();
        let cap = self.b[t] != 0 || (u == b'P' && f % 8 != t % 8);
        let mut s = String::new();
        if u == b'K' && t.abs_diff(f) == 2 {
            s.push_str(if t > f { "O-O" } else { "O-O-O" })
        } else {
            if u != b'P' {
                s.push(u as char);
                let mut other =
                    legal.iter().filter(|x|
                            x.1 == t && x.0 != f && self.b[x.0] == c);
                if other.clone().next().is_some() {
                    if !other.clone().any(|x| x.0 % 8 == f % 8) {
                        s.push((b'a' + (f % 8) as u8) as char)
                    } else if !other.any(|x| x.0 / 8 == f / 8) {
                        s.push((b'1' + (f / 8) as u8) as char)
                    } else { s += &name(f) }
                }
            } else if cap { s.push((b'a' + (f % 8) as u8) as char) }
            if cap { s.push('x') }
            s += &name(t);
            if p != 0 { s.push('='); s.push(p.to_ascii_uppercase() as char) }
        }
        let n = self.apply(m);
        if n.check() { s.push(if n.legal().is_empty() { '#' } else { '+' }) }
        s
    }
    pub fn fen(&self) -> String {
        format!("{} {} {}",self.key_inner(false),self.half,self.full)
    }
    pub fn key(&self) -> String { self.key_inner(true) }
    fn key_inner(&self, legal: bool) -> String {
        let mut out = String::new();
        for rank in (0..8).rev() {
            let mut empty = 0;
            for &c in &self.b[rank * 8..rank * 8 + 8] {
                if c == 0 { empty += 1; continue }
                if empty > 0 { out.push((b'0' + empty) as char); empty = 0 }
                out.push(c as char)
            }
            if empty > 0 { out.push((b'0' + empty) as char) }
            if rank > 0 { out.push('/') }
        }
        out += if self.w { " w " } else { " b " };
        if self.castle == 0 {
            out.push('-')
        } else {
            for (i, &c) in b"KQkq".iter().enumerate() {
                if self.castle & (1 << i) != 0 { out.push(c as char) }
            }
        }
        out.push(' ');
        if self.ep < 64 &&
                [-1,
                                1].iter().any(|&d|
                        offset(self.ep,
                                (if self.w { -1 } else { 1 },
                                    d)).is_some_and(|i|
                                self.b[i] == piece(b'P', self.w) &&
                                    (!legal ||
                                            !self.apply(Move(i, self.ep,
                                                            0)).attacked(self.king(self.w), !self.w)))) {
            out += &name(self.ep)
        } else { out.push('-') }
        out
    }
}
pub type Replay = Vec<(Pos, Move)>;

pub fn replay(g: &J, e: &J) -> Option<Replay> {
    let mut p = Pos::start();
    let mut v = vec![];
    for (i, s) in g["sans"].arr().iter().enumerate() {
        let u = e[i]["played"].s();
        let legal = p.legal();
        let m =
            if u.is_empty() {
                let want = import::clean(s.s());
                legal.iter().copied().find(|&m|
                            (want.starts_with('O') || want.contains(&name(m.1))) &&
                                import::clean(&p.san(m, &legal)) == want)?
            } else { Move::parse(u).filter(|m| legal.contains(m))? };
        v.push((p, m));
        p = p.apply(m)
    }
    Some(v)
}

pub fn color(w: bool) -> &'static str { if w { "w" } else { "b" } }

pub fn value(c: u8) -> i64 {
    match c.to_ascii_lowercase() {
        b'p' => 1,
        b'n' | b'b' => 3,
        b'r' => 5,
        b'q' => 9,
        _ => 0,
    }
}

pub fn label(c: u8) -> &'static str {
    match c.to_ascii_lowercase() {
        b'p' => "pawn",
        b'n' => "knight",
        b'b' => "bishop",
        b'r' => "rook",
        b'q' => "queen",
        _ => "king",
    }
}

impl Pos {
    pub fn pieces(&self, w: bool, kinds: &[u8]) -> Vec<usize> {
        (0..64).filter(|&i|
                    self.b[i].is_ascii_uppercase() == w &&
                        kinds.contains(&self.b[i].to_ascii_lowercase())).collect()
    }
    pub fn material(&self, w: bool) -> i64 {
        self.b.iter().filter(|x|
                        x.is_ascii_uppercase() == w).map(|&x| value(x)).sum()
    }
    pub fn attackers(&self, i: usize, w: bool) -> Vec<usize> {
        let mut out = vec![];
        let r = if w { -1 } else { 1 };
        for (dirs, c) in
            [(&[(r, -1), (r, 1)][..], b'P'), (KN, b'N'), (KING, b'K')] {
            for &d in dirs {
                if let Some(j) = offset(i, d) && self.b[j] == piece(c, w) {
                    out.push(j)
                }
            }
        }
        for (k, &d) in RAYS.iter().enumerate() {
            let mut at = i;
            while let Some(j) = offset(at, d) {
                let c = self.b[j];
                if c != 0 {
                    if c == piece(b'Q', w) ||
                            c == piece(if k < 4 { b'R' } else { b'B' }, w) {
                        out.push(j)
                    }
                    break
                }
                at = j
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pinned_ep() {
        let p=Pos::parse("4r1k1/8/8/3pP3/8/8/8/4K3 w - d6 0 1").unwrap();
        assert!(p.get("e5d6").is_none());
        assert!(p.key().ends_with(" -"));
        assert!(p.fen().contains(" d6 "));
    }
    #[test]
    fn illegal_fen() {
        for fen in ["8/8/8/8/8/8/8/8 w - - 0 1",
                    "4k3/8/8/8/8/8/8/4K3 w K - 0 1",
                    "4k3/8/8/8/8/8/8/4K3 b - e3 0 1"] {
            assert!(Pos::parse(fen).is_err());
        }
    }
}
