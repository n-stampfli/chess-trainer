# Third-party files

The project as a whole is GPL-3.0-or-later (`LICENSE`), because chessground and Stockfish are.
Each borrowed file keeps its own licence. Vendored in `static/vendor/` as unmodified release files from the npm registry tarballs
(downloaded with curl, unpacked with tar only: no npm, no install or postinstall scripts, no CDN at runtime).
The registry's sha512 integrity of each tarball matched what we downloaded.

| File | Version | Source URL | License | sha256 | Why |
|---|---|---|---|---|---|
| static/vendor/chessground.min.js | chessground 9.2.1 | https://registry.npmjs.org/chessground/-/chessground-9.2.1.tgz (`dist/chessground.min.js`) | GPL-3.0-or-later | 915457e1a6b84abd9778d3ea5317a9fccaf59f4caa78196efbd92f586c0f0e9b | the board (esbuild bundle made by the package's own `bundle` script) |
| static/vendor/chessground.base.css | chessground 9.2.1 | same tarball, `assets/chessground.base.css` | GPL-3.0-or-later | 77cbfd65f9b3f64f310a0b8eab0e34ef9f364172e4f678fc05c114b385a341a6 | board layout |
| static/vendor/chessground.brown.css | chessground 9.2.1 | same tarball, `assets/chessground.brown.css` | GPL-3.0-or-later | 80de613fe928a947e88b983835286f21c723738d9319b1f8868442bb56fb1577 | board colours |
| static/vendor/chessground.cburnett.css | chessground 9.2.1 | same tarball, `assets/chessground.cburnett.css` | GPL-3.0-or-later (cburnett piece set: GPL-2.0-or-later, by Colin M.L. Burnett) | f9216192b5383a83e62a81de1cf58520f7c251f6f24930f5710a3c797f78ced4 | piece images (inline data URIs) |
| static/vendor/chess.js | chess.js 1.4.0 | https://registry.npmjs.org/chess.js/-/chess.js-1.4.0.tgz (`dist/esm/chess.js`) | BSD-2-Clause | 76c7c34f0e2e9ab076521a5d6fe786a9cce537bb1b6f29d32a9c9970b5b232d2 | move rules |
| static/vendor/LICENSE.chessground | 9.2.1 | same tarball, `LICENSE` | (license text) | 8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903 | license text |
| static/vendor/LICENSE.chess.js | 1.4.0 | same tarball, `LICENSE` | (license text) | 0b3a3c2b4432a26bb18f9d06f5bba4de015bcc980306b7db28b06025495e2186 | license text |
| puzzles/subset.csv | Lichess puzzle DB, file dated 2026-12-01 | https://database.lichess.org/ | CC0 | ec9c6edd661bb881faebe58849b5604180777522528648d1be53ab2bb1cb1202 | puzzles (filtered; see `puzzles/SOURCE.txt`) |
| static/vendor/stockfish/stockfish-19-lite-single.js | stockfish (stockfish.js by Nathan Rugg) 19.0.2, Stockfish 19 | https://registry.npmjs.org/stockfish/-/stockfish-19.0.2.tgz (`bin/stockfish-19-lite-single.js`) | GPL-3.0 | 2ecba87750dc4dbd47085c1975610980f0cedba87ebab2e47a91f43ba5c3404c | engine worker for the game review, runs in the browser (lite, single-threaded: no cross-origin isolation needed) |
| static/vendor/stockfish/stockfish-19-lite-single.wasm | 19.0.2 | same tarball, `bin/stockfish-19-lite-single.wasm` | GPL-3.0 | ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de | the engine itself (1.8 MB, small network: weaker than full Stockfish but far above any human) |
| static/vendor/stockfish/LICENSE.stockfish | 19.0.2 | same tarball, `Copying.txt` | (GPL-3.0 text) | 0b383d5a63da644f628d99c33976ea6487ed89aaa59f0b3257992deac1171e6b | license text |
| openings/a.tsv | lichess-org/chess-openings @ 48a8c0e733facfdc9a3723fe882e51ec28014074 (2026-11-20) | https://raw.githubusercontent.com/lichess-org/chess-openings/48a8c0e733facfdc9a3723fe882e51ec28014074/a.tsv | CC0 | 3282e4c9155289a29224f9a85fba0decb46efa35c2fa5e39662d2ac48fb0f793 | opening names (ECO, name, moves) |
| openings/b.tsv | same commit | same URL pattern, `b.tsv` | CC0 | 2744a3890879bd9dce79093147fe5b6c3a9d9d42a3388af698e67b6829be1c48 | opening names |
| openings/c.tsv | same commit | `c.tsv` | CC0 | 447bbd4b15d68067b150faf12bf66aa14b18582cf80d736aaa7c0081131806ef | opening names |
| openings/d.tsv | same commit | `d.tsv` | CC0 | 1cf4057a8aece94f27bb3f278ad410ee2844831a642364eeceaafa091dbcceda | opening names |
| openings/e.tsv | same commit | `e.tsv` | CC0 | 48c6f6645b031a5937c8386839debab0e2e48837251687ba1afb6369677f8546 | opening names |
| static/vendor/fonts/Sora-ExtraBold.otf | Debian copy, 2026-12 | Debian fonts-sora, /usr/share/fonts/opentype/sora/Sora-ExtraBold.otf | SIL OFL 1.1 (see static/vendor/fonts/LICENSE.sora) | c8f9782e5a69ed3ab8755fbc6867792e9b16b147bb225e6ab1207d2e8f3301ad | font: big moments, 800 |
| static/vendor/fonts/Sora-SemiBold.otf | Debian copy, 2026-12 | Debian fonts-sora, /usr/share/fonts/opentype/sora/Sora-SemiBold.otf | SIL OFL 1.1 (see static/vendor/fonts/LICENSE.sora) | b61414694f73ccc25c64f4d357cc658b62a1b49939f894cebc2d0de108b300e1 | font: headings and numbers, 600 |
| static/vendor/fonts/Sora-Light.otf | Debian copy, 2026-12 | Debian fonts-sora, /usr/share/fonts/opentype/sora/Sora-Light.otf | SIL OFL 1.1 (see static/vendor/fonts/LICENSE.sora) | de660218ef50d1b66753f67820e5448bdf43b922ca1c6e6581c4e92c64c08691 | font: clocks, 300 |
| static/vendor/fonts/NotoSans-Regular.ttf | Debian copy, 2026-12 | Debian fonts-noto-core, /usr/share/fonts/truetype/noto/NotoSans-Regular.ttf | SIL OFL 1.1 (see static/vendor/fonts/LICENSE.noto) | 89c3c497f618fdaa0b2d1e98fef93582f28c71debd2c4a8cdf41f190ced2909d | font: reading text |
| static/vendor/fonts/NotoSans-Bold.ttf | Debian copy, 2026-12 | Debian fonts-noto-core, /usr/share/fonts/truetype/noto/NotoSans-Bold.ttf | SIL OFL 1.1 (see static/vendor/fonts/LICENSE.noto) | e83493c945848ecd4a9ad0f6d19164541a0d3e23a9c952304a00a46e00272ac5 | font: short emphasis, buttons |
| static/vendor/fonts/NotoSansMono-Regular.ttf | Debian copy, 2026-12 | Debian fonts-noto-core, /usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf | SIL OFL 1.1 (see static/vendor/fonts/LICENSE.noto) | 6b692c4b6d15ccf59f1c1fe8d11cb8a92f51960f3e9f1f523781755a3af7e29f | font: moves, clocks, ratings |
| static/vendor/fonts/NotoSerifDisplay-Italic.ttf | Debian copy, 2026-12 | Debian fonts-noto-core, /usr/share/fonts/truetype/noto/NotoSerifDisplay-Italic.ttf | SIL OFL 1.1 (see static/vendor/fonts/LICENSE.noto) | 96ad3a5588b1d6e564589d236b8fa1839e8169a6b87a055340c36b87904e93e0 | font: one voice phrase |

Review notes: `chess.js` is unminified; it was searched for network, eval and dynamic-import use: none.
`chessground.min.js` is minified; it was searched for URLs, fetch/XHR, eval, `new Function` and dynamic import:
the only URL is the SVG namespace. It was not diffed against a build from source.

Stockfish notes: the tarball's sha512 integrity matched the registry (`07S8KS41…`). It was unpacked with tar only; no
install scripts exist in this version and none were run. The engine's `.js` (28 KB, readable glue code) was searched: its
only `fetch`/`XMLHttpRequest` use is loading the `.wasm` next to it; no eval, `new Function`, dynamic import or other
URLs than two in comments/strings (the project page and the network name). The `.wasm` was not disassembled. The app's
CSP allows `'wasm-unsafe-eval'` for it (compiling WASM; no string eval) and `worker-src 'self'`.
The chess-openings repo has no LICENSE file in its root; its README states the data is public domain / CC0.

## Rust crates

Locked in `Cargo.lock`, fetched from crates.io at build time (not part of this repository). Licence expressions come
from the crate manifests; SQLite itself (bundled by `libsqlite3-sys`) is public domain. `ring` carries further
third-party notices in its own source.

| Crate | Version | License |
|---|---|---|
| bitflags | 2.13.3 | MIT OR Apache-2.0 |
| cc | 1.16.0 | MIT OR Apache-2.0 |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| core-foundation | 0.10.1 | MIT OR Apache-2.0 |
| core-foundation-sys | 0.8.7 | MIT OR Apache-2.0 |
| fallible-iterator | 0.3.0 | MIT/Apache-2.0 |
| fallible-streaming-iterator | 0.1.9 | MIT/Apache-2.0 |
| find-msvc-tools | 0.1.18 | MIT OR Apache-2.0 |
| foldhash | 0.1.5 | Zlib |
| getrandom | 0.2.17 | MIT OR Apache-2.0 |
| hashbrown | 0.15.5 | MIT OR Apache-2.0 |
| hashlink | 0.10.0 | MIT OR Apache-2.0 |
| libc | 0.2.192 | MIT OR Apache-2.0 |
| libsqlite3-sys | 0.35.0 | MIT |
| once_cell | 1.21.4 | MIT OR Apache-2.0 |
| openssl-probe | 0.2.2 | MIT OR Apache-2.0 |
| pkg-config | 0.3.34 | MIT OR Apache-2.0 |
| ring | 0.17.14 | Apache-2.0 AND ISC |
| rusqlite | 0.37.0 | MIT |
| rustls | 0.23.49 | Apache-2.0 OR ISC OR MIT |
| rustls-native-certs | 0.8.3 | Apache-2.0 OR ISC OR MIT |
| rustls-pki-types | 1.16.0 | MIT OR Apache-2.0 |
| rustls-webpki | 0.103.17 | ISC |
| schannel | 0.1.31 | MIT |
| security-framework | 3.7.0 | MIT OR Apache-2.0 |
| security-framework-sys | 2.17.0 | MIT OR Apache-2.0 |
| shlex | 2.0.1 | MIT OR Apache-2.0 |
| smallvec | 1.16.7 | MIT OR Apache-2.0 |
| socket2 | 0.6.1 | MIT OR Apache-2.0 |
| subtle | 2.6.1 | BSD-3-Clause |
| untrusted | 0.9.0 | ISC |
| vcpkg | 0.2.15 | MIT/Apache-2.0 |
| wasi | 0.11.1+wasi-snapshot-preview1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT |
| windows-link | 0.2.1 | MIT OR Apache-2.0 |
| windows-sys | 0.52.0 | MIT OR Apache-2.0 |
| windows-sys | 0.60.2 | MIT OR Apache-2.0 |
| windows-targets | 0.52.6 | MIT OR Apache-2.0 |
| windows-targets | 0.53.5 | MIT OR Apache-2.0 |
| windows_aarch64_gnullvm | 0.52.6 | MIT OR Apache-2.0 |
| windows_aarch64_gnullvm | 0.53.1 | MIT OR Apache-2.0 |
| windows_aarch64_msvc | 0.52.6 | MIT OR Apache-2.0 |
| windows_aarch64_msvc | 0.53.1 | MIT OR Apache-2.0 |
| windows_i686_gnu | 0.52.6 | MIT OR Apache-2.0 |
| windows_i686_gnu | 0.53.1 | MIT OR Apache-2.0 |
| windows_i686_gnullvm | 0.52.6 | MIT OR Apache-2.0 |
| windows_i686_gnullvm | 0.53.1 | MIT OR Apache-2.0 |
| windows_i686_msvc | 0.52.6 | MIT OR Apache-2.0 |
| windows_i686_msvc | 0.53.1 | MIT OR Apache-2.0 |
| windows_x86_64_gnu | 0.52.6 | MIT OR Apache-2.0 |
| windows_x86_64_gnu | 0.53.1 | MIT OR Apache-2.0 |
| windows_x86_64_gnullvm | 0.52.6 | MIT OR Apache-2.0 |
| windows_x86_64_gnullvm | 0.53.1 | MIT OR Apache-2.0 |
| windows_x86_64_msvc | 0.52.6 | MIT OR Apache-2.0 |
| windows_x86_64_msvc | 0.53.1 | MIT OR Apache-2.0 |
| zeroize | 1.9.2 | Apache-2.0 OR MIT |
