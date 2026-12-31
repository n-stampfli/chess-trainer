use super::*;
use crate::wire::Clock;
use std::net::TcpStream;
const CSP: &str =
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const SMALL: usize = 64 << 10;
static SMALL_BYTES: AtomicUsize = AtomicUsize::new(0);
static DATABASE_REQUESTS: AtomicUsize = AtomicUsize::new(0);
static DOWNLOADS: AtomicUsize = AtomicUsize::new(0);
static UPLOADS: AtomicUsize = AtomicUsize::new(0);
static BYTES: AtomicUsize = AtomicUsize::new(0);

struct Permit(&'static AtomicUsize, usize);

impl Drop for Permit {
    fn drop(&mut self) { self.0.fetch_sub(self.1, Ordering::Relaxed); }
}

fn reserve(counter: &'static AtomicUsize, n: usize, max: usize)
    -> Option<Permit> {
    counter.try_update(Ordering::Relaxed, Ordering::Relaxed,
                |v|
                    (v + n <=
                                max).then_some(v + n)).ok().map(|_| Permit(counter, n))
}

// Charge actual received bytes until dispatch completes. The small pool
// can accommodate a maximum-sized small request on every connection.
fn receive(input: &mut impl BufRead, n: usize, clock: &Clock)
    -> Result<(J, Permit), Reply> {
    let (counter, limit) = if n <= SMALL {
        (&SMALL_BYTES, wire::SLOTS * SMALL)
    } else {
        (&BYTES, 2 << 20)
    };
    let mut permit = Permit(counter, 0);
    let mut bytes = Vec::new();
    while bytes.len() < n {
        let chunk = input.fill_buf().map_err(|_| error(408, "body read timed out"))?;
        if clock.expired() { return Err(error(408, "body read timed out")) }
        if chunk.is_empty() { return Err(error(400, "bad json")) }
        let take = (n - bytes.len()).min(chunk.len());
        counter.try_update(Ordering::Relaxed, Ordering::Relaxed,
            |v| (v + take <= limit).then_some(v + take))
            .map_err(|_| error(503, "busy"))?;
        permit.1 += take;
        bytes.extend_from_slice(&chunk[..take]);
        input.consume(take);
    }
    let value = loads(&bytes).map_err(|_| error(400, "bad json"))?;
    Ok((value, permit))
}

fn limit(p: &str) -> Option<usize> {
    Some(match p {
            "/api/result" | "/api/games/refresh" | "/api/log/event" |
                "/api/vision/round" => 4096,
            "/api/autopuzzles/failed" | "/api/play/takeback" |
                "/api/play/finish" | "/api/play/draw" | "/api/play/abandon" =>
                512,
            "/api/play/hint" => 256,
            "/api/drills/answer" | "/api/mixed/result" => 2048,
            "/api/openings/line" => 65536,
            "/api/openings/answer" | "/api/openings/line/active" |
                "/api/openings/line/delete" | "/api/plans/answer" |
                "/api/play/start" | "/api/play/move" => 1024,
            _ =>
                match p.split('/').collect::<Vec<_>>().as_slice() {
                    ["", "api", "games", id, what @ ("analysis" | "train")] if
                        valid_id(id, 64) =>
                        if *what == "analysis" { 131072 } else { 4096 },
                    ["", "api", "puzzles", id, "delete"] if
                        id.starts_with('u') && (2..=10).contains(&id.len()) &&
                            id[1..].bytes().all(|b| b.is_ascii_digit()) => 4096,
                    _ => return None,
                },
        })
}

fn decode(s: &str) -> String {
    let mut b = s.replace('+', " ").into_bytes();
    let mut i = 0;
    let mut j = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() &&
                    let Ok(t) = std::str::from_utf8(&b[i + 1..i + 3]) &&
                let Ok(v) = u8::from_str_radix(t, 16) {
            b[j] = v;
            i += 3
        } else { b[j] = b[i]; i += 1 }
        j += 1
    }
    String::from_utf8_lossy(&b[..j]).into_owned()
}

fn file(path: &str) -> Option<(std::fs::File, &'static str, bool)> {
    let mut parts = vec![];
    for x in path.split('/') {
        match x {
            "" | "." => {}
            ".." => { parts.pop(); }
            _ => parts.push(x),
        }
    }
    if parts.is_empty() { parts.push("index.html") }
    let root = std::fs::canonicalize("static").ok()?;
    let p = root.join(parts.join("/")).canonicalize().ok()?;
    if !p.starts_with(root) || !p.is_file() { return None }
    let mime =
        match p.extension().and_then(|x| x.to_str()).unwrap_or("") {
            "js" => "text/javascript; charset=utf-8",
            "html" => "text/html; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "wasm" => "application/wasm",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            "json" => "application/json; charset=utf-8",
            _ => "application/octet-stream",
        };
    Some((std::fs::File::open(p).ok()?, mime, parts[0] == "vendor"))
}

// Keep the method even on a broken request line so HEAD never receives a body.
fn line(r: &mut impl BufRead) -> io::Result<(String, Option<u16>)> {
    let mut v = vec![];
    let read = r.take(65537).read_until(b'\n', &mut v);
    if v.is_empty() {
        read?;
        return Err(io::ErrorKind::UnexpectedEof.into())
    }
    let status = if v.len() > 65536 {
        Some(414)
    } else if read.is_err() || !v.ends_with(b"\n") {
        Some(400)
    } else {
        None
    };
    let text = v.into_iter().map(char::from).collect::<String>();
    Ok((text.trim_end().into(), status))
}

pub fn stream(app: &App, mut r: impl BufRead, w: impl Write,
              clock: &Clock, socket: Option<&TcpStream>) -> io::Result<()> {
    let mut w = io::BufWriter::new(w);
    loop {
        clock.begin(None);
        let Ok((start, malformed)) = line(&mut r) else { break };
        let mut parts = start.split_ascii_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("");
        let version = parts.next().unwrap_or("");
        let mut close = true;
        let mut static_file = None;
        let mut download = None;
        let mut export = None;
        let mut drain = 0;
        let result = (|| {
            if clock.expired() { return error(408, "request head timed out") }
            if let Some(code) = malformed {
                return error(code, if code == 414 { "request line too long" } else { "incomplete request line" })
            }
            if !matches!(version,"HTTP/1.1"|"HTTP/1.0") ||
                    parts.next().is_some() {
                return error(400, "bad HTTP version")
            }
            let mut h = HashMap::new();
            let mut size = 0;
            loop {
                let line = line(&mut r);
                if clock.expired() { return error(408, "request head timed out") }
                let Ok((l, None)) = line else { return error(400, "bad headers") };
                if l.is_empty() { break }
                size += l.len();
                if size > 65536 || h.len() >= 100 {
                    return error(431, "too many headers")
                }
                let Some((k, v)) =
                    l.split_once(':') else { return error(400, "bad header") };
                let k = k.trim().to_lowercase();
                if k == "transfer-encoding" ||
                        h.contains_key(&k) &&
                            matches!(k.as_str(),"content-length"|"content-type"|"sec-fetch-site")
                    {
                    return error(400, "ambiguous headers")
                }
                h.insert(k, v.trim().to_string());
            }
            let header = |k: &str| h.get(k).map_or("", String::as_str);
            if target.contains('\0') { return error(400, "bad path") }
            let t = target.split('#').next().unwrap();
            let (path, query) = t.split_once('?').unwrap_or((t, ""));
            let path = if path.starts_with("//") {
                &path[path.len() - path.trim_start_matches('/').len() - 1..]
            } else { path };
            let mut q = obj!();
            let mut seen = HashSet::new();
            for x in query.split('&') {
                if let Some((k, v)) = x.split_once('=') && !v.is_empty() {
                    if !seen.insert(decode(k)) {
                        if matches!(decode(k).as_str(),"since"|"limit"|"kind") {
                            q.set("duplicate", true)
                        }
                        continue
                    }
                    if seen.len() > 128 {
                        return error(400, "too many parameters")
                    }
                    q.set(&decode(k), decode(v))
                }
            }
            let mut permit = None;
            let body =
                match method {
                    "GET" | "HEAD" => {
                        if !matches!(header("content-length"),""|"0") {
                            return error(400, "unexpected body")
                        }
                        None
                    }
                    "POST" => {
                        drain = header("content-length").parse::<usize>().unwrap_or(0);
                        let Some(max) =
                            limit(path) else { return error(404, "not found") };
                        if !header("content-type").split(';').next().unwrap().trim().eq_ignore_ascii_case("application/json")
                            {
                            return error(415, "Content-Type must be application/json")
                        }
                        if h.contains_key("sec-fetch-site") &&
                                !matches!(header("sec-fetch-site"),"same-origin"|"none") {
                            return error(403, "cross-site request refused")
                        }
                        let Ok(n) =
                            header("content-length").parse::<i64>() else {
                                return error(411, "length required")
                            };
                        if n < 0 { return error(400, "bad length") }
                        if n as usize > max { return error(413, "too large") }
                        let n = n as usize;
                        let _upload = if n > SMALL {
                            let Some(slot) = reserve(&UPLOADS, 1, 72) else {
                                return error(503, "busy")
                            };
                            Some(slot)
                        } else { None };
                        clock.begin(Some(n));
                        if header("expect").eq_ignore_ascii_case("100-continue") {
                            let _ = w.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                            let _ = w.flush();
                        }
                        let (j, charge) = match receive(&mut r, n, clock) {
                            Ok(pair) => pair,
                            Err(reply) => return reply,
                        };
                        drain = 0;
                        permit = Some(charge);
                        Some(j)
                    }
                    _ => return error(501, "unsupported method"),
                };
            close =
                version == "HTTP/1.0" ||
                    header("connection").eq_ignore_ascii_case("close");
            if !path.starts_with("/api/") {
                static_file = file(path);
                if let Some((f, _, _)) = &static_file {
                    if method != "HEAD" && f.metadata().is_ok_and(|m| m.len() > 512 << 10) {
                        download = reserve(&DOWNLOADS, 1, 64);
                        if download.is_none() {
                            static_file = None;
                            return error(503, "large downloads busy")
                        }
                    }
                    return (200, J::Null)
                }
                return error(404, "not found")
            }
            // Leave at least 32 handler slots outside the database queue.
            let _database_slot = if path != "/api/health" {
                let Some(slot) = reserve(&DATABASE_REQUESTS, 1, 64) else {
                    return error(503, "database busy, please retry")
                };
                Some(slot)
            } else { None };
            if path == "/api/log" && body.is_none() {
                return match export::build(app, &q) {
                    Ok(page) => {
                        export = Some(page);
                        (200, J::Null)
                    }
                    Err(reply) => reply,
                }
            }
            let reply =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(||
                                app.request(path, &q,
                                    body))).unwrap_or_else(|_| error(500, "request failed"));
            drop(permit);
            reply
        })();
        let (code, obj) = result;
        let data = dumps(&obj);
        let (len, ty, cache) =
            if let Some(page) = &export {
                (page.length, "application/json", "no-cache")
            } else if let Some((f, ty, v)) = &static_file {
                (f.metadata()?.len(), *ty,
                    if *v { "max-age=86400" } else { "no-cache" })
            } else { (data.len() as u64, "application/json", "no-cache") };
        let reason =
            match code {
                200 => "OK",
                400 => "Bad Request",
                403 => "Forbidden",
                404 => "Not Found",
                408 => "Request Timeout",
                409 => "Conflict",
                411 => "Length Required",
                413 => "Content Too Large",
                414 => "Request-URI Too Long",
                415 => "Unsupported Media Type",
                429 => "Too Many Requests",
                431 => "Request Header Fields Too Large",
                501 => "Not Implemented",
                502 => "Bad Gateway",
                503 => "Service Unavailable",
                _ => "Internal Server Error",
            };
        write!(w,"HTTP/1.1 {code} {reason}\r\nServer: ChessTrainer\r\nDate: {}\r\nContent-Type: {ty}\r\nContent-Length: {len}\r\nCache-Control: {cache}\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: {CSP}\r\nReferrer-Policy: no-referrer\r\n",py::http_date())?;
        if close { w.write_all(b"Connection: close\r\n")? }
        if code == 503 { w.write_all(b"Retry-After: 1\r\n")? }
        w.write_all(b"\r\n")?;
        if method != "HEAD" {
            if let Some(page) = &mut export {
                if let Some(socket) = socket {
                    socket.set_write_timeout(Some(std::time::Duration::from_secs(35)))?;
                }
                page.send(&mut w)?;
            } else if let Some((f, _, _)) = static_file {
                io::copy(&mut f.take(len), &mut w)?;
            } else { w.write_all(data.as_bytes())? }
        }
        w.flush()?;
        if export.is_some() && let Some(socket) = socket {
            socket.set_write_timeout(Some(std::time::Duration::from_secs(10)))?;
        }
        drop(download);
        if close {
            if drain > 0 && let Some(socket) = socket {
                wire::drain(socket, drain)?;
            }
            break
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_byte_limit_releases_on_drop() {
        let permits: Vec<_> = (0..16).map(|_| reserve(&BYTES,131072,2<<20).unwrap()).collect();
        assert!(reserve(&BYTES,1,2<<20).is_none());
        drop(permits);
        assert_eq!(BYTES.load(Ordering::Relaxed),0);
    }
    #[test]
    fn route_limits() {
        assert_eq!(limit("/api/play/hint"),Some(256));
        assert_eq!(limit("/api/games/abc/analysis"),Some(131072));
        assert_eq!(limit("/api/games/abc/extra/analysis"),None);
    }
}
