// TCP admission and total request deadlines, adapted from keyboard-server.
use super::*;
use std::{
    cell::Cell,
    io::BufReader,
    net::{Shutdown, TcpListener, TcpStream},
    sync::{atomic::AtomicBool, mpsc},
    time::{Duration, Instant},
};

pub const SLOTS: usize = 96;

pub struct Clock {
    end: Cell<Instant>,
    head: Cell<bool>,
}

impl Clock {
    pub fn new() -> Self {
        Self { end: Cell::new(Instant::now()), head: Cell::new(true) }
    }

    pub fn begin(&self, body: Option<usize>) {
        self.head.set(body.is_none());
        let seconds = 10 + (body.unwrap_or(0) >> 16) as u64;
        self.end.set(Instant::now() + Duration::from_secs(seconds));
    }

    fn surrender(&self, waiting: &AtomicBool) -> bool {
        self.head.get() && waiting.swap(false, Ordering::Relaxed)
    }

    pub fn expired(&self) -> bool {
        Instant::now() >= self.end.get()
    }
}

struct Wire<'a> {
    socket: &'a TcpStream,
    clock: &'a Clock,
    waiting: &'a AtomicBool,
}

impl Read for Wire<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let head = self.clock.head.get();
        loop {
            // Only an incomplete head (including idle keep-alive) yields.
            if self.clock.surrender(self.waiting) {
                self.socket.shutdown(Shutdown::Both)?;
                return Err(io::ErrorKind::ConnectionAborted.into());
            }
            let left = self.clock.end.get().saturating_duration_since(Instant::now());
            if left.is_zero() { return Err(io::ErrorKind::TimedOut.into()) }
            let timeout = if head { left.min(Duration::from_millis(100)) } else { left };
            self.socket.set_read_timeout(Some(timeout))?;
            match self.socket.read(buf) {
                Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => continue,
                result => return result,
            }
        }
    }
}

struct Slot(mpsc::SyncSender<()>);
impl Drop for Slot {
    fn drop(&mut self) { let _ = self.0.send(()); }
}

fn address(host: &str, port: &str) -> String {
    let host = if host.is_empty() { "0.0.0.0" } else { host };
    format!("{host}:{port}")
}

#[test]
fn empty_host() {
    assert_eq!(address("", "0"), "0.0.0.0:0");
}

pub fn serve(app: Arc<App>) -> io::Result<()> {
    let listener = TcpListener::bind(address(&setting("HOST","127.0.0.1"), &setting("PORT","8080")))?;
    println!("chess-trainer on http://{} ({} puzzles)",listener.local_addr()?,app.count);
    let pressure = Arc::new(AtomicBool::new(false));
    let (send, recv) = mpsc::sync_channel(SLOTS);
    for _ in 0..SLOTS { send.send(()).unwrap(); }
    for socket in listener.incoming().flatten() {
        if recv.try_recv().is_err() {
            pressure.store(true, Ordering::Relaxed);
            recv.recv().unwrap();
            pressure.store(false, Ordering::Relaxed);
        }
        let slot = Slot(send.clone());
        let app = app.clone();
        let waiting = pressure.clone();
        let _ = std::thread::Builder::new().stack_size(4194304).spawn(move || -> io::Result<()> {
            let _slot = slot;
            socket.set_nodelay(true)?;
            socket.set_write_timeout(Some(Duration::from_secs(10)))?;
            socket2::SockRef::from(&socket).set_send_buffer_size(65536)?;
            let clock = Clock::new();
            let input = BufReader::new(Wire { socket: &socket, clock: &clock, waiting: &waiting });
            http::stream(&app, input, &socket, &clock, Some(&socket))
        });
    }
    Ok(())
}

// Send FIN before draining. A sender still writing a rejected body can then
// read the final response. Neither a trickle nor a huge declaration extends it.
pub fn drain(socket: &TcpStream, remaining: usize) -> io::Result<()> {
    socket.shutdown(Shutdown::Write)?;
    let mut socket = socket;
    discard(remaining, Instant::now() + Duration::from_secs(2), |buf, left| {
        socket.set_read_timeout(Some(left))?;
        socket.read(buf)
    })
}

fn discard(remaining: usize, end: Instant,
           mut read: impl FnMut(&mut [u8], Duration) -> io::Result<usize>) -> io::Result<()> {
    let mut buf = [0; 16384];
    let mut left = remaining.min(2 << 20);
    while left > 0 {
        let time = end.saturating_duration_since(Instant::now());
        if time.is_zero() { break }
        let n = left.min(buf.len());
        let used = read(&mut buf[..n], time)?;
        if used == 0 { break }
        left -= used;
    }
    Ok(())
}

#[test]
fn only_one_head_yields_and_never_a_body() {
    let clock = Clock::new();
    let waiting = AtomicBool::new(true);
    clock.begin(Some(131072));
    assert!(!clock.surrender(&waiting));
    clock.begin(None);
    assert!(clock.surrender(&waiting));
    assert!(!clock.surrender(&waiting));
}

#[test]
fn discard_is_bounded_by_time_and_bytes() {
    let mut total = 0;
    discard(3 << 20, Instant::now() + Duration::from_secs(2), |buf, left| {
        assert!(left <= Duration::from_secs(2));
        total += buf.len();
        Ok(buf.len())
    }).unwrap();
    assert_eq!(total, 2 << 20);
    discard(1, Instant::now(), |_, _| panic!("read past deadline")).unwrap();
}
