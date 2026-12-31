// A restart intentionally forgets outstanding puzzles. An acknowledged
// attempt is looked up in SQLite before consulting this in-memory index.
use std::collections::VecDeque;

#[derive(Default)]
pub struct Served(VecDeque<(String, f64)>);

impl Served {
    pub fn mark(&mut self, key: String, now: f64) {
        self.0.retain(|(k, _)| *k != key);
        self.0.push_back((key, now));
        if self.0.len() > 5000 {
            self.0.pop_front();
        }
    }

    pub fn contains(&self, key: &str, now: f64) -> bool {
        self.0.iter().any(|(k, ts)| k == key && now - ts <= 21600.)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn expiry_refresh_and_eviction() {
        let mut s = Served::default();
        for i in 0..5000 {
            s.mark(i.to_string(), 0.);
        }
        s.mark("0".into(), 5.);
        s.mark("extra".into(), 6.);
        assert!(!s.contains("1", 7.));
        assert!(s.contains("0", 21605.));
        assert!(!s.contains("0", 21605.1));
        assert!(s.contains("extra", 21605.1));
    }
}
