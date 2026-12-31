use super::*;
use std::io::BufReader;
use std::sync::OnceLock;
fn tls_config() -> Option<Arc<rustls::ClientConfig>> {
    static CONFIG: OnceLock<Option<Arc<rustls::ClientConfig>>> =
        OnceLock::new();
    CONFIG.get_or_init(||
                {
                    let mut roots = rustls::RootCertStore::empty();
                    let found = rustls_native_certs::load_native_certs();
                    for cert in found.certs { let _ = roots.add(cert); }
                    #[allow(deprecated)]
                    let provider =
                        Arc::new(rustls::crypto::ring::default_provider());
                    let config =
                        rustls::ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions().ok()?.with_root_certificates(roots).with_no_client_auth();
                    Some(Arc::new(config))
                }).clone()
}
pub type Answer = (u16, i64, Vec<u8>);

fn read_line(r: &mut impl BufRead) -> io::Result<String> {
    let mut s = String::new();
    r.take(65537).read_line(&mut s)?;
    if s.len() > 65536 || !s.ends_with('\n') {
        return Err(io::ErrorKind::InvalidData.into())
    }
    Ok(s.trim_end().into())
}

fn response(mut r: impl BufRead) -> io::Result<Answer> {
    let invalid = || io::Error::from(io::ErrorKind::InvalidData);
    let status =
        read_line(&mut r)?.split_whitespace().nth(1).and_then(|s|
                        s.parse().ok()).ok_or_else(invalid)?;
    let (mut wait, mut len, mut chunk) = (0, None, false);
    for i in 0..100 {
        let line = read_line(&mut r)?;
        if line.is_empty() { break }
        if i == 99 { return Err(invalid()) }
        if let Some((k, v)) = line.split_once(':') {
            match k.to_lowercase().as_str() {
                "retry-after" if status == 429 => {
                    let v = v.trim().trim_start_matches('+');
                    wait = v.parse().unwrap_or_else(|_| {
                        if !v.is_empty() && v.len() <= 4300 && v.bytes().all(|b|b.is_ascii_digit()) {
                            3600
                        } else { 0 }
                    });
                }
                "content-length" =>
                    len =
                        Some(v.trim().parse::<usize>().map_err(|_| invalid())?),
                "transfer-encoding" =>
                    chunk = v.trim().eq_ignore_ascii_case("chunked"),
                _ => (),
            }
        }
    }
    let mut body = vec![];
    const MAX: usize = 64 << 20;
    let oversized = || io::Error::from(io::ErrorKind::FileTooLarge);
    if chunk {
        loop {
            let line = read_line(&mut r)?;
            let n =
                usize::from_str_radix(line.split(';').next().unwrap(),
                            16).map_err(|_| invalid())?;
            if n == 0 { break }
            let at = body.len();
            if n > MAX - at { return Err(oversized()) }
            body.resize(at + n, 0);
            r.read_exact(&mut body[at..])?;
            if !read_line(&mut r)?.is_empty() { return Err(invalid()) }
        }
    } else if let Some(n) = len {
        if n > MAX { return Err(oversized()) }
        body.resize(n, 0);
        r.read_exact(&mut body)?
    } else {
        r.take(MAX as u64 + 1).read_to_end(&mut body)?;
        if body.len() > MAX { return Err(oversized()) }
    }
    Ok((status, wait, body))
}

pub fn fetch(url: &str) -> io::Result<Answer> {
    let path =
        url.strip_prefix("https://api.chess.com/").filter(|p|
                        p.bytes().all(|b|
                                b.is_ascii_alphanumeric() ||
                                    b"/_-".contains(&b))).ok_or(io::ErrorKind::InvalidInput)?;
    let request =
        format!("GET /{path} HTTP/1.1\r\nAccept-Encoding: identity\r\nHost: api.chess.com\r\nUser-Agent: chess-trainer/1.0 (personal study tool)\r\nAccept: application/json\r\nConnection: close\r\n\r\n");

    {
        use std::{
            net::{TcpStream, ToSocketAddrs},
            time::Duration,
        };
        let host = "api.chess.com";
        let timeout = Duration::from_secs(20);
        let tcp =
            (host,
                                        443).to_socket_addrs()?.take(6).find_map(|addr|
                            TcpStream::connect_timeout(&addr,
                                    timeout).ok()).ok_or(io::ErrorKind::NotConnected)?;
        tcp.set_read_timeout(Some(timeout))?;
        tcp.set_write_timeout(Some(timeout))?;
        let client =
            rustls::ClientConnection::new(tls_config().ok_or(io::ErrorKind::InvalidData)?,
                        host.try_into().unwrap()).map_err(io::Error::other)?;
        let mut stream = rustls::StreamOwned::new(client, tcp);
        stream.write_all(request.as_bytes())?;
        stream.flush()?;
        response(BufReader::new(stream))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn known_differences() {
        let retry = response(&b"HTTP/1.1 429 Busy\r\nRetry-After: 1_000\r\n\r\n"[..]).unwrap();
        assert_eq!(retry.1, 0);
        struct MissingClose;
        impl Read for MissingClose {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::ErrorKind::UnexpectedEof.into())
            }
        }
        let stream = (&b"HTTP/1.1 200 OK\r\n\r\n{}"[..]).chain(MissingClose);
        assert_eq!(response(BufReader::new(stream)).unwrap_err().kind(),io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn response_framing() {
        let answer=response(&b"HTTP/1.1 429 Busy\r\nrEtRy-AfTer: 9999\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n"[..]).unwrap();
        assert_eq!(answer,(429,9999,b"{}".to_vec()));
        let busy=response(&b"HTTP/1.1 503 Busy\r\nRetry-After: 9999\r\nContent-Length: 0\r\n\r\n"[..]).unwrap();
        assert_eq!(busy,(503,0,vec![]));
        for request in ["Content-Length: 67108865\r\n\r\n","Transfer-Encoding: chunked\r\n\r\n4000001\r\n"] {
            let header = format!("HTTP/1.1 200 OK\r\n{request}");
            assert_eq!(response(header.as_bytes()).unwrap_err().kind(), io::ErrorKind::FileTooLarge);
        }
        assert!(response(&b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n{}"[..]).is_err());
    }
}
