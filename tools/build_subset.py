#!/usr/bin/env python3
"""Build puzzles/subset.csv from the Lichess puzzle database (CC0).

Usage:
  python3 tools/build_subset.py lichess_db_puzzle.csv.zst [-o puzzles/subset.csv]
  (the input may also be the already unpacked .csv; .zst needs the `zstd` CLI)

The output is deterministic: same input file -> same bytes. The input's
sha256 is printed; compare it with puzzles/SOURCE.txt.
"""
import argparse
import csv
import hashlib
import subprocess
import sys

THEMES = ["fork", "pin", "skewer", "hangingPiece", "mateIn1", "mateIn2",
          "backRankMate", "discoveredAttack", "doubleCheck"]
# A puzzle with several wanted themes is filed under the rarest one first,
# so the small themes keep their puzzles and no puzzle appears twice.
PRIORITY = ["doubleCheck", "skewer", "discoveredAttack", "backRankMate",
            "pin", "hangingPiece", "fork", "mateIn1", "mateIn2"]
MIN_RATING, MAX_RATING = 500, 1300
MIN_POPULARITY, MIN_PLAYS = 80, 500
MAX_PER_THEME = 400
N_BUCKETS = 8
BUCKET = 100  # spread the rating range evenly: equal share per 100-point band
OUT_FIELDS = ["PuzzleId", "FEN", "Moves", "Rating", "Popularity", "NbPlays",
              "Theme", "Themes"]


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def open_rows(path):
    if path.endswith(".zst"):
        proc = subprocess.Popen(["zstd", "-dc", path], stdout=subprocess.PIPE,
                                text=True, encoding="utf-8")
        return proc, csv.DictReader(proc.stdout)
    return None, csv.DictReader(open(path, newline="", encoding="utf-8"))


def theme_of(themes):
    """The single theme a puzzle is filed under, or None."""
    have = set(themes.split())
    for t in PRIORITY:
        if t in have:
            return t
    return None


def passes(row):
    try:
        return (MIN_RATING <= int(row["Rating"]) <= MAX_RATING
                and int(row["Popularity"]) >= MIN_POPULARITY
                and int(row["NbPlays"]) >= MIN_PLAYS
                and len(row["Moves"].split()) >= 2)
    except (KeyError, ValueError):
        return False


def rank_key(r):
    # best first: popularity, plays, then id for a stable tie-break
    return (-int(r["Popularity"]), -int(r["NbPlays"]), r["PuzzleId"])


def select(rows, max_per_theme=MAX_PER_THEME):
    """rows: iterable of dict rows. Returns the chosen rows, sorted by theme, rating, id."""
    by_theme = {t: {} for t in THEMES}
    for r in rows:
        if not passes(r):
            continue
        t = theme_of(r["Themes"])
        if t is None:
            continue
        b = min((int(r["Rating"]) - MIN_RATING) // BUCKET, N_BUCKETS - 1)  # 1300 joins the top band
        by_theme[t].setdefault(b, []).append(r)
    chosen = []
    for t in THEMES:
        buckets = by_theme[t]
        for b in buckets:
            buckets[b].sort(key=rank_key)
        keys = sorted(buckets)
        picked, taken = [], {b: 0 for b in keys}
        # round-robin over the bands, best-ranked first, until the cap
        while len(picked) < max_per_theme:
            progress = False
            for b in keys:
                if len(picked) >= max_per_theme:
                    break
                if taken[b] < len(buckets[b]):
                    picked.append(buckets[b][taken[b]])
                    taken[b] += 1
                    progress = True
            if not progress:
                break
        for r in picked:
            chosen.append(dict(r, Theme=t))
    chosen.sort(key=lambda r: (THEMES.index(r["Theme"]), int(r["Rating"]), r["PuzzleId"]))
    return chosen


def write(rows, out):
    with open(out, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, OUT_FIELDS, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        w.writerows(rows)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input")
    ap.add_argument("-o", "--output", default="puzzles/subset.csv")
    a = ap.parse_args(argv)
    print("input sha256:", sha256_file(a.input))
    proc, rows = open_rows(a.input)
    chosen = select(rows)
    if proc:
        proc.stdout.close()
        if proc.wait() != 0:
            sys.exit("zstd failed")
    write(chosen, a.output)
    counts = {}
    for r in chosen:
        counts[r["Theme"]] = counts.get(r["Theme"], 0) + 1
    print("wrote", a.output, len(chosen), "puzzles", counts)
    print("output sha256:", sha256_file(a.output))


if __name__ == "__main__":
    main()
