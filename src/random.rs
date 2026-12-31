// MT19937 with CPython integer seeding and getrandbits rejection sampling.

pub struct Rng {
    mt: [u32; 624],
    at: usize,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        let mut mt = [0u32; 624];
        mt[0] = 19650218;
        for i in 1..624 {
            let x = mt[i - 1];
            mt[i] =
                1812433253u32.wrapping_mul(x ^
                            (x >> 30)).wrapping_add(i as u32)
        }
        let keys = [seed as u32, (seed >> 32) as u32];
        let mut i = 1;
        for k in 0..1247 {
            let x = mt[i - 1];
            let a =
                mt[i] ^
                    (x ^
                                (x >>
                                        30)).wrapping_mul(if k < 624 {
                            1664525
                        } else { 1566083941 });
            let j = if keys[1] == 0 { 0 } else { k % 2 };
            mt[i] =
                if k < 624 {
                    a.wrapping_add(keys[j]).wrapping_add(j as u32)
                } else { a.wrapping_sub(i as u32) };
            i += 1;
            if i == 624 { mt[0] = mt[623]; i = 1 }
        }
        mt[0] = 1 << 31;
        Self { mt, at: 624 }
    }
    fn word(&mut self) -> u32 {
        if self.at >= 624 {
            for i in 0..624 {
                let y =
                    (self.mt[i] & 0x80000000) |
                        (self.mt[(i + 1) % 624] & 0x7fffffff);
                self.mt[i] =
                    self.mt[(i + 397) % 624] ^ (y >> 1) ^
                        if y & 1 != 0 { 0x9908b0df } else { 0 }
            }
            self.at = 0
        }
        let mut y = self.mt[self.at];
        self.at += 1;
        y ^= y >> 11;
        y ^= (y << 7) & 0x9d2c5680;
        y ^= (y << 15) & 0xefc60000;
        y ^ (y >> 18)
    }
    pub fn float(&mut self) -> f64 {
        ((self.word() >> 5) as f64 * 67108864. + (self.word() >> 6) as f64) /
            9007199254740992.
    }
    pub fn pick(&mut self, n: usize) -> usize {
        assert!(n>0);
        loop {
            let x = self.word() >> (n as u32).leading_zeros();
            if (x as usize) < n { return x as usize }
        }
    }
    pub fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() { v.swap(i, self.pick(i + 1)) }
    }
    pub fn sample<T: Clone>(&mut self, items: &[T], n: usize) -> Vec<T> {
        let mut size = 21;
        if n > 5 { let mut p = 1; while p < n * 3 { p *= 4 } size += p }
        if items.len() <= size {
            let mut v = items.to_vec();
            (0..n).map(|_|
                        { let i = self.pick(v.len()); v.swap_remove(i) }).collect()
        } else {
            let mut seen = std::collections::HashSet::new();
            (0..n).map(|_|
                        loop {
                            let i = self.pick(items.len());
                            if seen.insert(i) { break items[i].clone() }
                        }).collect()
        }
    }
}
