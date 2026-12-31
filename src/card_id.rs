// First eight MD5 bytes in hex, the existing database's position identifier.

pub fn key(side: &str, pos: &str) -> String {
    let mut b = format!("{side}|{pos}").into_bytes();
    let bits = b.len() as u64 * 8;
    b.push(128);
    while b.len() % 64 != 56 { b.push(0) }
    b.extend(bits.to_le_bytes());
    let mut h = [0x67452301u32, 0xefcdab89, 0x98badcfe, 0x10325476];
    for block in b.as_chunks::<64>().0 {
        let [mut a, mut b, mut c, mut d] = h;
        for i in 0..64 {
            let (f, g, r) =
                match i {
                    0..16 => ((b & c) | (!b & d), i, [7, 12, 17, 22]),
                    16..32 =>
                        ((d & b) | (!d & c), (5 * i + 1) % 16, [5, 9, 14, 20]),
                    32..48 => (b ^ c ^ d, (3 * i + 5) % 16, [4, 11, 16, 23]),
                    _ => (c ^ (b | !d), 7 * i % 16, [6, 10, 15, 21]),
                };
            let k = (((i + 1) as f64).sin().abs() * 4294967296.) as u32;
            let m =
                u32::from_le_bytes(block[4 *
                                        g..4 * g + 4].try_into().unwrap());
            let t =
                a.wrapping_add(f).wrapping_add(k).wrapping_add(m).rotate_left(r[i
                            % 4]);
            (a, b, c, d) = (d, b.wrapping_add(t), b, c)
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d]) {
            *x = x.wrapping_add(y)
        }
    }
    format!("{:08x}{:08x}",h[0].swap_bytes(),h[1].swap_bytes())
}
