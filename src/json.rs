//! json.loads and json.dumps as Python does them: NaN and Infinity, large integers,
//! UTF-8/16/32 input, key order, the float text of repr() and ASCII-only output with ", " and ": ".

use crate::py;
type PyStr=Vec<u32>;
use std::collections::HashMap;
use std::fmt::Write;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    /// The digits as written (with "-"): Python integers have no size limit.
    Int(Box<str>),
    Float(f64),
    Str(String),
    // A JSON string with unpaired surrogate code points. Keep the original
    // for JSON output and a scalar view for consumers such as the PGN reader.
    Wide(Box<(PyStr, String)>),
    List(Vec<Value>),
    Dict(Vec<(String, Value)>),
}

impl Value {
    pub fn int(n: i64) -> Self {
        Value::Int(n.to_string().into())
    }

    pub fn text(s: &str) -> Self {
        Value::Str(s.to_owned())
    }

    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Dict(entries) => entries.iter().find(|(k, _)| k==key).map(|e| &e.1),
            _ => None,
        }
    }
}

/// An object in the given order.
pub fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Dict(entries.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

/// Bound recursive parsing, copying and destruction on connection threads.
const MAX_DEPTH: usize = 64;

#[derive(Debug, PartialEq)]
pub enum Error {
    /// Not JSON: Python raises ValueError and answers 400.
    Invalid,
    /// Deeper than our parser permits.
    TooDeep,
}

/// json.detect_encoding + bytes.decode(..., "surrogatepass")
fn decode(b: &[u8]) -> Option<PyStr> {
    let wide = |b: &[u8], size: usize, little: bool| -> Option<PyStr> {
        if !b.len().is_multiple_of(size) {
            return None;
        }
        let units = b.chunks(size).map(|c| {
            let fold = |v: u32, &x: &u8| (v << 8) | u32::from(x);
            if little { c.iter().rev().fold(0, fold) } else { c.iter().fold(0, fold) }
        });
        let mut out: PyStr = Vec::with_capacity(b.len() / size);
        if size == 4 {
            for u in units {
                if u > 0x10ffff {
                    return None;
                }
                out.push(u);
            }
        } else {
            let mut units = units.peekable();
            while let Some(u) = units.next() {
                match units.peek() {
                    Some(&low) if (0xd800..0xdc00).contains(&u) && (0xdc00..0xe000).contains(&low) => {
                        units.next();
                        out.push(0x10000 + ((u - 0xd800) << 10) + (low - 0xdc00));
                    }
                    _ => out.push(u),
                }
            }
        }
        Some(out)
    };
    if let Some(rest) = b.strip_prefix(&[0, 0, 0xfe, 0xff]) {
        return wide(rest, 4, false);
    }
    if let Some(rest) = b.strip_prefix(&[0xff, 0xfe, 0, 0]) {
        return wide(rest, 4, true);
    }
    if let Some(rest) = b.strip_prefix(&[0xfe, 0xff]) {
        return wide(rest, 2, false);
    }
    if let Some(rest) = b.strip_prefix(&[0xff, 0xfe]) {
        return wide(rest, 2, true);
    }
    if let Some(rest) = b.strip_prefix(&[0xef, 0xbb, 0xbf]) {
        return utf8(rest);
    }
    if b.len() >= 4 {
        if b[0] == 0 {
            return if b[1] != 0 { wide(b, 2, false) } else { wide(b, 4, false) };
        }
        if b[1] == 0 {
            return if b[2] != 0 || b[3] != 0 { wide(b, 2, true) } else { wide(b, 4, true) };
        }
    } else if b.len() == 2 {
        if b[0] == 0 {
            return wide(b, 2, false);
        }
        if b[1] == 0 {
            return wide(b, 2, true);
        }
    }
    utf8(b)
}

/// UTF-8 that also lets encoded surrogates through.
fn utf8(mut b: &[u8]) -> Option<PyStr> {
    let mut out: PyStr = Vec::with_capacity(b.len());
    loop {
        match std::str::from_utf8(b) {
            Ok(s) => {
                out.extend(s.chars().map(u32::from));
                return Some(out);
            }
            Err(e) => {
                let (good, rest) = b.split_at(e.valid_up_to());
                out.extend(std::str::from_utf8(good).ok()?.chars().map(u32::from));
                match rest {
                    [0xed, x @ 0xa0..=0xbf, y @ 0x80..=0xbf, ..] => {
                        out.push(0xd000 | (u32::from(x & 0x3f) << 6) | u32::from(y & 0x3f));
                        b = &rest[3..];
                    }
                    _ => return None,
                }
            }
        }
    }
}

struct Parser<'a> {
    s: &'a [u32],
    i: usize,
    depth: usize,
    remaining: usize,
}

impl Parser<'_> {
    fn peek(&self) -> u32 {
        self.s.get(self.i).copied().unwrap_or(0)
    }

    fn is(&self, c: u8) -> bool {
        self.peek() == u32::from(c)
    }

    fn eat(&mut self, c: u8) -> bool {
        let found = self.is(c);
        self.i += usize::from(found);
        found
    }

    fn space(&mut self) {
        while matches!(self.peek(), 9 | 10 | 13 | 32) {
            self.i += 1;
        }
    }

    fn word(&mut self, w: &str) -> bool {
        let found = self.s[self.i..].len() >= w.len() && w.bytes().zip(&self.s[self.i..]).all(|(a, &b)| u32::from(a) == b);
        if found {
            self.i += w.len();
        }
        found
    }

    fn value(&mut self) -> Result<Value, Error> {
        // Bound decoded memory for a very wide archive, not just its byte count.
        self.remaining = self.remaining.checked_sub(1).ok_or(Error::Invalid)?;
        match char::from_u32(self.peek()).unwrap_or('\0') {
            '"' => self.string(),
            '{' => self.nested(Self::dict),
            '[' => self.nested(Self::list),
            _ if self.word("null") => Ok(Value::Null),
            _ if self.word("true") => Ok(Value::Bool(true)),
            _ if self.word("false") => Ok(Value::Bool(false)),
            _ if self.word("NaN") => Ok(Value::Float(f64::NAN)),
            _ if self.word("Infinity") => Ok(Value::Float(f64::INFINITY)),
            _ if self.word("-Infinity") => Ok(Value::Float(f64::NEG_INFINITY)),
            _ => self.number(),
        }
    }

    fn nested(&mut self, read: fn(&mut Self) -> Result<Value, Error>) -> Result<Value, Error> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Error::TooDeep);
        }
        self.i += 1;
        let value = read(self);
        self.depth -= 1;
        value
    }

    fn list(&mut self) -> Result<Value, Error> {
        let mut items = Vec::new();
        self.space();
        if self.eat(b']') {
            return Ok(Value::List(items));
        }
        loop {
            self.space();
            items.push(self.value()?);
            self.space();
            if self.eat(b']') {
                // A body holds up to 180,000 small lists and objects: spare room in each would add up.
                items.shrink_to_fit();
                return Ok(Value::List(items));
            }
            if !self.eat(b',') {
                return Err(Error::Invalid);
            }
        }
    }

    /// A repeated key keeps its first position and takes the last value.
    fn dict(&mut self) -> Result<Value, Error> {
        let mut entries: Vec<(String, Value)> = Vec::new();
        let mut seen: HashMap<String, usize> = HashMap::new();
        self.space();
        if self.eat(b'}') {
            return Ok(Value::Dict(entries));
        }
        loop {
            self.space();
            if !self.is(b'"') {
                return Err(Error::Invalid);
            }
            let Value::Str(key) = self.string()? else { return Err(Error::Invalid) };
            self.space();
            if !self.eat(b':') {
                return Err(Error::Invalid);
            }
            self.space();
            let value = self.value()?;
            match seen.get(&key) {
                Some(&at) => entries[at].1 = value,
                None => {
                    seen.insert(key.clone(), entries.len());
                    entries.push((key, value));
                }
            }
            self.space();
            if self.eat(b'}') {
                entries.shrink_to_fit();
                return Ok(Value::Dict(entries));
            }
            if !self.eat(b',') {
                return Err(Error::Invalid);
            }
        }
    }

    fn hex4(&self, at: usize) -> Option<u32> {
        let part = self.s.get(at..at + 4)?;
        part.iter().try_fold(0, |v, &c| Some(v * 16 + char::from_u32(c)?.to_digit(16)?))
    }

    fn string(&mut self) -> Result<Value, Error> {
        self.i += 1;
        let mut out = Vec::new();
        loop {
            let c = *self.s.get(self.i).ok_or(Error::Invalid)?;
            self.i += 1;
            match c {
                34 => {
                    out.shrink_to_fit();
                    if let Some(text) = out.iter().copied().map(char::from_u32).collect::<Option<String>>() {
                        return Ok(Value::Str(text))
                    }
                    let view = out.iter().map(|&c| char::from_u32(c).unwrap_or(char::REPLACEMENT_CHARACTER)).collect();
                    return Ok(Value::Wide(Box::new((out, view))));
                }
                0..32 => return Err(Error::Invalid),
                92 => {
                    let e = *self.s.get(self.i).ok_or(Error::Invalid)?;
                    self.i += 1;
                    out.push(match char::from_u32(e) {
                        Some('"') => 34,
                        Some('\\') => 92,
                        Some('/') => 47,
                        Some('b') => 8,
                        Some('f') => 12,
                        Some('n') => 10,
                        Some('r') => 13,
                        Some('t') => 9,
                        Some('u') => {
                            let mut u = self.hex4(self.i).ok_or(Error::Invalid)?;
                            self.i += 4;
                            if (0xd800..0xdc00).contains(&u) && self.s.get(self.i..self.i + 2) == Some(&[92, 117]) {
                                let low = self.hex4(self.i + 2).ok_or(Error::Invalid)?;
                                if (0xdc00..0xe000).contains(&low) {
                                    u = 0x10000 + ((u - 0xd800) << 10) + (low - 0xdc00);
                                    self.i += 6;
                                }
                            }
                            u
                        }
                        _ => return Err(Error::Invalid),
                    });
                }
                c => out.push(c),
            }
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.i;
        while (48..=57).contains(&self.peek()) {
            self.i += 1;
        }
        self.i - start
    }

    fn number(&mut self) -> Result<Value, Error> {
        let start = self.i;
        self.eat(b'-');
        if !self.eat(b'0') && self.digits() == 0 {
            return Err(Error::Invalid);
        }
        let mut float = false;
        let mark = self.i;
        if self.eat(b'.') {
            if self.digits() > 0 {
                float = true;
            } else {
                self.i = mark;
            }
        }
        let mark = self.i;
        if self.eat(b'e') || self.eat(b'E') {
            if !self.eat(b'-') {
                self.eat(b'+');
            }
            if self.digits() > 0 {
                float = true;
            } else {
                self.i = mark;
            }
        }
        let text: String = self.s[start..self.i].iter().map(|&c| c as u8 as char).collect();
        if float {
            text.parse().map(Value::Float).map_err(|_| Error::Invalid)
        } else if text.trim_start_matches('-').len() > 4300 {
            Err(Error::Invalid) // Python's limit for int from text: a ValueError
        } else {
            Ok(if text=="-0"{Value::int(0)}else{Value::Int(text.into())})
        }
    }
}

/// json.loads(bytes)
pub fn loads(bytes: &[u8]) -> Result<Value, Error> {
    let s = decode(bytes).ok_or(Error::Invalid)?;
    let mut p = Parser { s: &s, i: 0, depth: 0, remaining: 500_000 };
    p.space();
    let value = p.value()?;
    p.space();
    if p.i == s.len() { Ok(value) } else { Err(Error::Invalid) }
}

fn write_str(s: &str, out: &mut String) {
    write_points(s.chars().map(u32::from), out)
}

fn write_points(points: impl Iterator<Item=u32>, out: &mut String) {
    out.push('"');
    for c in points {
        match c {
            34 => out.push_str("\\\""),
            92 => out.push_str("\\\\"),
            8 => out.push_str("\\b"),
            12 => out.push_str("\\f"),
            10 => out.push_str("\\n"),
            13 => out.push_str("\\r"),
            9 => out.push_str("\\t"),
            32..127 => out.push(c as u8 as char),
            0x10000.. => {
                let v = c - 0x10000;
                let _ = write!(out, "\\u{:04x}\\u{:04x}", 0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
            }
            _ => {
                let _ = write!(out, "\\u{c:04x}");
            }
        }
    }
    out.push('"');
}

fn write(v: &Value, out: &mut String, compact:bool) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Int(digits) => out.push_str(digits),
        Value::Float(f) if f.is_nan() => out.push_str("NaN"),
        Value::Float(f) if f.is_infinite() => out.push_str(if *f > 0.0 { "Infinity" } else { "-Infinity" }),
        Value::Float(f) => out.push_str(&py::float_repr(*f)),
        Value::Str(s) => write_str(s, out),
        Value::Wide(raw) => write_points(raw.0.iter().copied(), out),
        Value::List(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push_str(if compact{","}else{", "});
                }
                write(item, out,compact);
            }
            out.push(']');
        }
        Value::Dict(entries) => {
            out.push('{');
            for (i, (key, item)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push_str(if compact{","}else{", "});
                }
                write_str(key, out);
                out.push_str(if compact{":"}else{": "});
                write(item, out,compact);
            }
            out.push('}');
        }
    }
}

/// json.dumps(value)
pub fn dumps(v: &Value) -> String {
    let mut out = String::new();
    write(v, &mut out,false);
    out
}
macro_rules! convert {($t:ty,$f:expr)=>{impl From<$t> for Value{fn from(x:$t)->Self{($f)(x)}}}}
convert!(&str,Value::text);
convert!(String,Value::Str);
convert!(bool,Value::Bool);
convert!(usize,|x|Value::int(x as i64));
convert!(i32,|x|Value::int(x as i64));
convert!(i64,Value::int);
convert!(f64,Value::Float);
convert!(&Value,Value::clone);
impl<T:Into<Value>> From<Vec<T>> for Value{fn from(x:Vec<T>)->Self{Self::List(x.into_iter().map(Into::into).collect())}}
impl<T:Into<Value>> From<Option<T>> for Value{fn from(x:Option<T>)->Self{x.map_or(Self::Null,Into::into)}}
impl std::ops::Index<&str> for Value{type Output=Self;fn index(&self,k:&str)->&Self{self.get(k).unwrap_or(&Self::Null)}}
impl std::ops::Index<usize> for Value{type Output=Self;fn index(&self,k:usize)->&Self{self.arr().get(k).unwrap_or(&Self::Null)}}
impl Value{
pub fn arr(&self)->&[Self]{if let Self::List(x)=self{x}else{&[]}}
pub fn fields(&self)->&[(String,Self)]{if let Self::Dict(x)=self{x}else{&[]}}
pub fn set(&mut self,k:&str,x:impl Into<Self>){if let Self::Dict(v)=self{if let Some(e)=v.iter_mut().find(|e|e.0==k){e.1=x.into()}else{v.push((k.into(),x.into()))}}}
pub fn s(&self)->&str{match self {Self::Str(x)=>x,Self::Wide(w)=>&w.1,_=>""}}
pub fn integer(&self)->Option<i64>{if let Self::Int(x)=self{x.parse().ok()}else{None}}
pub fn i(&self)->i64{self.integer().unwrap_or(0)}
pub fn f(&self)->f64{if let Self::Float(x)=self{*x}else{self.i() as f64}}
pub fn yes(&self)->bool{matches!(self,Self::Bool(true))}
pub fn null(&self)->bool{matches!(self,Self::Null)}
pub fn within(&self,min:i64,max:i64)->bool{self.integer().is_some_and(|n|(min..=max).contains(&n))}
}
pub fn compact(v: &Value)->String{let mut s=String::new();write(v,&mut s,true);s}
