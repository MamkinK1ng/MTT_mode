"""Merge a partner's GTOW_capture folder into ours.

usage: python merge_capture.py <ours> <theirs> [--apply]

A lineup is identified by format + stacks (the solution-set prefix MTTGeneral_/MTTSimpleTest_
is ignored, like the extension does). Lineups we don't have are copied as they are; lineups
both have are merged into our file: union of nodes (a node both have: the one with more
cells/EV, ours on a tie), bubble factors and bounties from whichever has them, complete if
either is. Without --apply only the report is printed.
"""
import json
import os
import sys
from collections import Counter


def fmt_of(g):
    return g[g.index("_") + 1:] if "_" in g else g


def load_dir(d):
    out, bad = {}, []
    for name in os.listdir(d):
        if not name.endswith(".json") or name.startswith("_"):
            continue
        p = os.path.join(d, name)
        try:
            with open(p, encoding="utf-8") as f:
                t = json.load(f)
            if not isinstance(t, dict) or not t.get("gametype") or not isinstance(t.get("nodes"), dict):
                raise ValueError("not a tree")
        except Exception as e:  # noqa: BLE001
            bad.append(f"{name}: {e}")
            continue
        out[(fmt_of(t["gametype"]), t.get("stacks", ""))] = (name, t)
    return out, bad


def node_score(n):
    if not isinstance(n, dict):
        return (0, 0, 0)
    return (len(n.get("cells") or {}), len(n.get("ev") or {}), len(n.get("legend") or []))


def filled(b):
    return sum(1 for x in (b or {}).values() if x.get("usd") is not None and x.get("bb") is not None)


def merge(ours, theirs):
    t = dict(ours)
    nodes = dict(ours["nodes"])
    stats = Counter()
    for k, n in theirs["nodes"].items():
        if k not in nodes:
            nodes[k] = n
            stats["new_nodes"] += 1
        elif node_score(n) > node_score(nodes[k]):
            nodes[k] = n
            stats["better_nodes"] += 1
    t["nodes"] = nodes
    if not t.get("bubble") and theirs.get("bubble"):
        t["bubble"] = theirs["bubble"]
        stats["bubble_added"] += 1
    if theirs.get("bounties") and filled(theirs["bounties"]) > filled(t.get("bounties")):
        t["bounties"] = {**(t.get("bounties") or {}), **theirs["bounties"]}
        stats["bounties_added"] += 1
    if theirs.get("complete") and not t.get("complete"):
        t["complete"] = True
        stats["became_complete"] += 1
    return t, stats


def main():
    ours_dir, theirs_dir = sys.argv[1], sys.argv[2]
    apply = "--apply" in sys.argv
    ours, bad_o = load_dir(ours_dir)
    theirs, bad_t = load_dir(theirs_dir)
    print(f"ours: {len(ours)} lineups, theirs: {len(theirs)} lineups")
    for b in bad_t:
        print("  unreadable (theirs):", b)
    for b in bad_o:
        print("  unreadable (ours):", b)

    by_fmt = {}
    total = Counter()
    for key, (name, t) in sorted(theirs.items()):
        row = by_fmt.setdefault(key[0], Counter())
        row["theirs"] += 1
        thin = sum(1 for n in t["nodes"].values() if node_score(n)[0] < 169)
        if thin:
            row["thin_nodes_theirs"] += thin
        if key not in ours:
            row["new"] += 1
            total["new"] += 1
            if apply:
                dst = os.path.join(ours_dir, name)
                with open(dst, "w", encoding="utf-8") as f:
                    json.dump(t, f, ensure_ascii=False)
            continue
        oname, o = ours[key]
        merged, st = merge(o, t)
        if st:
            row["improved"] += 1
            total["improved"] += 1
            total.update(st)
            if apply:
                with open(os.path.join(ours_dir, oname), "w", encoding="utf-8") as f:
                    json.dump(merged, f, ensure_ascii=False)
        else:
            row["same_or_ours_better"] += 1
            total["same"] += 1

    print(f"\n{'format':38} {'theirs':>6} {'new':>5} {'improved':>8} {'same':>5}")
    for fm, r in sorted(by_fmt.items()):
        extra = f"  (thin nodes: {r['thin_nodes_theirs']})" if r["thin_nodes_theirs"] else ""
        print(f"{fm:38} {r['theirs']:6} {r['new']:5} {r['improved']:8} {r['same_or_ours_better']:5}{extra}")
    print("\ntotal:", dict(total))
    print("APPLIED" if apply else "dry run (nothing written)")


if __name__ == "__main__":
    main()
