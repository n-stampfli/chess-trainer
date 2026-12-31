// Validate the envelope without constructing the array. Keep its byte range
// in the original response (also needed verbatim by the SQLite cache).
// Each iteration decodes just one game or URL with the normal JSON parser.
use super::*;
use json::Error::{self, Invalid, TooDeep};
use std::ops::Range;

pub struct Document {
    pub body: String,
    selected: Range<usize>,
}

struct Scan<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl Scan<'_> {
    fn peek(&self) -> Option<u8> { self.bytes.get(self.pos).copied() }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\n' | b'\t' | b'\r')) { self.pos += 1 }
    }

    fn eat(&mut self, byte: u8) -> bool {
        self.space();
        if self.peek() != Some(byte) { return false }
        self.pos += 1;
        true
    }

    fn string(&mut self) -> Result<(), Error> {
        if !self.eat(b'"') { return Err(Invalid) }
        while let Some(c) = self.peek() {
            self.pos += 1;
            match c {
                b'"' => return Ok(()),
                0..=31 => return Err(Invalid),
                b'\\' => {
                    match self.peek() {
                        Some(b'u') => {
                            let hex = self.bytes.get(self.pos+1..self.pos+5).ok_or(Invalid)?;
                            if !hex.iter().all(u8::is_ascii_hexdigit) { return Err(Invalid) }
                            self.pos += 4;
                        }
                        Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => (),
                        _ => return Err(Invalid),
                    }
                    self.pos += 1;
                }
                _ => (),
            }
        }
        Err(Invalid)
    }

    fn value(&mut self, depth: usize) -> Result<(), Error> {
        self.space();
        match self.peek().ok_or(Invalid)? {
            b'"' => self.string(),
            open @ (b'{' | b'[') => {
                if depth == 64 { return Err(TooDeep) }
                self.pos += 1;
                let close = if open == b'{' { b'}' } else { b']' };
                if self.eat(close) { return Ok(()) }
                loop {
                    if open == b'{' {
                        self.string()?;
                        if !self.eat(b':') { return Err(Invalid) }
                    }
                    self.value(depth+1)?;
                    if self.eat(close) { return Ok(()) }
                    if !self.eat(b',') { return Err(Invalid) }
                }
            }
            _ => {
                let start = self.pos;
                while matches!(self.peek(), Some(b'a'..=b'z'|b'A'..=b'Z'|b'0'..=b'9'|b'.'|b'-'|b'+')) {
                    self.pos += 1;
                }
                if self.pos-start > 8192 { return Err(Invalid) }
                loads(&self.bytes[start..self.pos]).map(|_| ())
            }
        }
    }
}

impl Document {
    pub fn parse(data: Vec<u8>, field: &str) -> Result<Self, Error> {
        let body = String::from_utf8(data).map_err(|_| Invalid)?;
        let bytes = body.as_bytes();
        let mut s = Scan { bytes, pos: if body.starts_with('\u{feff}') { 3 } else { 0 } };
        let mut selected = 0..0;
        if s.eat(b'{') {
            if !s.eat(b'}') {
                loop {
                    s.space();
                    let key = s.pos;
                    s.string()?;
                    let matches = s.pos-key <= 64 && loads(&bytes[key..s.pos])?.s() == field;
                    if !s.eat(b':') { return Err(Invalid) }
                    s.space();
                    let start = s.pos;
                    s.value(1)?;
                    if matches { selected = start..s.pos }
                    if s.eat(b'}') { break }
                    if !s.eat(b',') { return Err(Invalid) }
                }
            }
        } else {
            s.value(0)?;
        }
        s.space();
        if s.pos != bytes.len() { return Err(Invalid) }
        Ok(Self { body, selected })
    }

    pub fn items(&self) -> Result<Items<'_>, Reply> {
        let mut bytes = &self.body.as_bytes()[self.selected.clone()];
        bytes = match bytes.first() {
            Some(b'[') => &bytes[1..bytes.len()-1],
            Some(b'{' | b'"') | None => &[],
            _ => return Err(error(502, "invalid chess.com list")),
        };
        Ok(Items(Scan { bytes, pos: 0 }))
    }
}

pub struct Items<'a>(Scan<'a>);

impl Items<'_> {
    pub fn next(&mut self) -> Result<Option<J>, Reply> {
        let s = &mut self.0;
        s.space();
        if s.peek().is_none() { return Ok(None) }
        let start = s.pos;
        s.value(2).map_err(|_| error(502, "invalid chess.com item"))?;
        let item = &s.bytes[start..s.pos];
        s.eat(b',');
        if item.len() > 2 << 20 {
            return Err(error(502, "chess.com item exceeds 2 MiB"))
        }
        loads(item).map(Some).map_err(|_| error(502, "invalid or overly complex chess.com item"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn escaped_keys_delimiters_and_duplicates() {
        let d = Document::parse(br#"{"games":null,"g\u0061mes":["]}",{"s":"\"", "nested":[[],1]}],"unused":true}"#.to_vec(), "games").unwrap();
        let mut list = d.items().unwrap();
        assert_eq!(list.next().unwrap().unwrap().s(), "]}");
        assert_eq!(list.next().unwrap().unwrap()["s"].s(), "\"");
        assert!(list.next().unwrap().is_none());
        for bad in [r#"{"games":[true,]}"#,r#"{"games":[1] garbage}"#,r#"{"games":[true]}!"#] {
            assert!(Document::parse(bad.as_bytes().to_vec(), "games").is_err());
        }
    }
}
