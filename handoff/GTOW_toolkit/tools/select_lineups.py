"""Picks the useful lineups from a collected lineup list and writes a priority list.

Input: a list saved by the extension's "Собрать список" button
(Downloads/GTOW_capture/_lineups_<gametype>.txt: CSV, header = positions, rows = stacks in bb).
Output: priority/<format>.txt for the extension: one URL stacks string per line ("10.125-20.125-…"),
best first. The auto run goes through it top to bottom.

Selection is a greedy set cover over (position, stack) cells:
  * stacks in --short (default 5..25 bb): every position × every stack in at least --reps tables;
  * stacks below --short: once per position;
  * stacks above --short up to --deep-max: once per position, in bins of --bin bb;
  * tables with all stacks equal go first;
  * on equal gain the table with the smaller total stack wins.
--deep-group LO HI then appends a second group: tables with average stack in (LO, HI] that cover
each (position, short stack) once more, i.e. short stacks playing against big ones.

Examples (the lists shipped in priority/ were made this way):
  python select_lineups.py lineups/_lineups_MTTGeneral_ICM6m1000PTFT.txt --max-avg 40 --deep-group 30 40
  python select_lineups.py lineups/_lineups_MTTGeneral_ICM8m200PTFT.txt --max-avg 30
"""
import argparse
import collections
import csv
import re
import sys
from pathlib import Path


def load(path):
    rows = list(csv.reader(open(path, encoding="utf-8-sig")))
    return rows[0], [tuple(int(round(float(v))) for v in r) for r in rows[1:] if r]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("csv")
    ap.add_argument("--out", help="default: ../gtow_capture_ext/priority/<format>.txt")
    ap.add_argument("--max-avg", type=float, default=40)
    ap.add_argument("--short", type=int, nargs=2, default=[5, 25], metavar=("LO", "HI"))
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--min-stack", type=int, default=2)
    ap.add_argument("--deep-max", type=int, default=40)
    ap.add_argument("--bin", type=int, default=3)
    ap.add_argument("--deep-group", type=float, nargs=2, metavar=("AVG_LO", "AVG_HI"))
    a = ap.parse_args()

    header, rows = load(a.csv)
    n = len(header)
    lo, hi = a.short
    pool = [r for r in rows if sum(r) / n <= a.max_avg]

    def cells(r):
        out = []
        for p, s in enumerate(r):
            if a.min_stack <= s <= hi:
                out.append((p, s))
            elif hi < s <= a.deep_max:
                out.append((p, "bin%d" % ((s - hi - 1) // a.bin)))
        return out

    def need(c):
        return a.reps if isinstance(c[1], int) and lo <= c[1] <= hi else 1

    avail = collections.Counter(c for r in pool for c in cells(r))
    target = {c: min(need(c), avail[c]) for c in avail}
    have = collections.Counter()
    chosen = [r for r in pool if len(set(r)) == 1]
    for r in chosen:
        have.update(cells(r))
    rest = [r for r in pool if r not in chosen]
    gain = lambda r: sum(1 for c in set(cells(r)) if have[c] < target[c])
    while rest:
        best = max(rest, key=lambda r: (gain(r), -sum(r)))
        if gain(best) == 0:
            break
        chosen.append(best)
        rest.remove(best)
        have.update(cells(best))
    print(f"main group: {len(chosen)} of {len(pool)} tables with avg <= {a.max_avg}")

    if a.deep_group:
        dlo, dhi = a.deep_group
        deep = [r for r in rows if dlo < sum(r) / n <= dhi and r not in chosen]
        short_cells = lambda r: {(p, s) for p, s in enumerate(r) if lo <= s <= hi}
        got, extra = set(), []
        while deep:
            best = max(deep, key=lambda r: (len(short_cells(r) - got), -sum(r)))
            if not short_cells(best) - got:
                break
            extra.append(best)
            deep.remove(best)
            got |= short_cells(best)
        chosen += extra
        print(f"deep group: {len(extra)} tables, covers {len(got)} of {n * (hi - lo + 1)} position+stack cells")

    m = re.search(r"_lineups_[^_]+_(.+)\.(txt|csv)$", Path(a.csv).name)
    out = a.out or str(Path(__file__).resolve().parent.parent / "gtow_capture_ext" / "priority" / f"{m.group(1) if m else 'list'}.txt")
    Path(out).write_text("\n".join("-".join(f"{v}.125" for v in r) for r in chosen) + "\n", encoding="utf-8")
    print(f"{len(chosen)} lineups -> {out}")


if __name__ == "__main__":
    sys.exit(main())
