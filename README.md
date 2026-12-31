# chess-trainer

A self-hosted chess trainer in the browser: tactics puzzles by theme, and a Stockfish review of your own chess.com games.

![The theme list with a fresh, empty database](docs/screenshot.png)

## What it does
- Tactics puzzles from the Lichess puzzle database, grouped by theme, with a level per theme.
- Imports your recent games from the public chess.com API and analyses them with Stockfish in your browser.
- Turns your own mistakes into new puzzles.
- Openings drill with a starter repertoire, plan questions, board vision and safety drills.
- Play against simple bots with a coach that explains mistakes.

The server is written in Rust, the page in plain JavaScript, the data lives in one SQLite file.

## Install and start
You need git, Rust 1.97 or newer and a C compiler (SQLite is built from source; Debian/Ubuntu packages: `git`, `build-essential`). Game import also needs the system's root certificates (`ca-certificates`). Start from the repository folder, because
the program finds `static/`, `puzzles/` and `openings/` relative to it.

```sh
cargo build --release --locked
CHESS_COM_USER=your-chess-com-name ./target/release/chess-trainer
```

Then open http://127.0.0.1:8080. `CHESS_COM_USER` is only needed for game import.

With Docker: `CHESS_COM_USER=your-chess-com-name docker compose up --build`.

All settings are listed in `.env.example`.

## Tests
```sh
cargo test --release
node --test tests/js/*.test.mjs
```
The first runs the Rust unit tests, the second (needs Node.js) the tests of the page's logic.

## Limits and what was not tested
- **No login.** Anyone who can reach the port can use and change your data.
- Single user.
- The Rust tests cover only a small part of the server (parsing, deadlines, export). The server was rewritten from an
  earlier Python version and compared against it; those comparisons are not part of this repository.
- Import from the real chess.com service and the Docker image were not tested while preparing this repository.
- `puzzles/subset.csv` can be rebuilt with `python3 tools/build_subset.py lichess_db_puzzle.csv.zst` (needs Python and the
  `zstd` program); where to download the input, and its checksum, are in `puzzles/SOURCE.txt`.

## Licence and credits
GPL-3.0-or-later (see `LICENSE`), because it includes GPL code: chessground and Stockfish.
Copyright (c) 2026 n-stampfli.

- [chessground](https://github.com/lichess-org/chessground) (GPL-3.0-or-later), with the cburnett pieces by Colin M.L. Burnett (GPL-2.0-or-later)
- [Stockfish.js](https://github.com/nmrugg/stockfish.js) / Stockfish (GPL-3.0); the `.wasm` file is the published build, its source is in that repository
- [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause)
- Puzzles from the [Lichess database](https://database.lichess.org/) and opening names from
  [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) (both CC0)
- Fonts Sora and Noto (SIL OFL 1.1)

Versions, checksums and licence files: `THIRD-PARTY.md`.
This project is not affiliated with chess.com or Lichess.
