"""LP-merge probe for the 4-bit comparator blocks of the depth-8 netlist.

Each 4-bit LT/GT block is an 8-input, 256-row RCG cover.  This script measures
how many gates/synapses pairwise LP merge removes from those blocks; it does not
rewire the full 434-gate netlist.
"""

from __future__ import annotations

import sys
import time
from fractions import Fraction
from math import lcm

import numpy as np
from scipy.optimize import linprog

N = 8
ROWS = 1 << N


def points(mask: int, value: int):
    free = (~mask) & ((1 << N) - 1)
    sub = free
    while True:
        yield value | sub
        if sub == 0:
            break
        sub = (sub - 1) & free


def maximal_cubes(error_set):
    cubes = set()
    for x in error_set:
        mask = (1 << N) - 1
        value = x
        changed = True
        while changed:
            changed = False
            for i in range(N):
                if not (mask >> i) & 1:
                    continue
                nm = mask & ~(1 << i)
                nv = value & nm
                if all(p in error_set for p in points(nm, nv)):
                    mask, value = nm, nv
                    changed = True
        cubes.add((mask, value))
    ordered = sorted(cubes, key=lambda c: (c[0].bit_count(), c[0], c[1]))
    kept = []
    for cube in ordered:
        if any((cube[0] & o[0]) == o[0] and (cube[1] & o[0]) == o[1] for o in kept):
            continue
        kept.append(cube)
    return kept


def cover(cubes, error_set):
    uncovered = set(error_set)
    selected = []
    cover_map = {c: set(points(*c)) & error_set for c in cubes}
    while uncovered:
        best = max(cubes, key=lambda c: (len(cover_map[c] & uncovered), -c[0].bit_count(), -c[0], -c[1]))
        gain = cover_map[best] & uncovered
        if not gain:
            break
        selected.append(best)
        uncovered -= gain
    return selected


def gate(cube):
    mask, value = cube
    literals = [(i, (value >> i) & 1) for i in range(N) if (mask >> i) & 1]
    theta = sum(1 for _i, b in literals if b == 1)
    pts = {x for x in range(ROWS) if all(((x >> i) & 1) == b for i, b in literals)}
    return {"weights": literals, "theta": theta, "points": pts}


def lp_merge(a, b, negative):
    positive = a["points"] | b["points"]
    rows = []
    for x in positive:
        rows.append([-((x >> i) & 1) for i in range(N)] + [1])
    for x in negative:
        rows.append([((x >> i) & 1) for i in range(N)] + [-1])
    res = linprog(c=np.zeros(N + 1), A_ub=np.array(rows, float), b_ub=-np.ones(len(rows)),
                  bounds=[(-10, 10)] * (N + 1), method="highs")
    if not res.success:
        return None
    fracs = [Fraction(float(v)).limit_denominator(1000) for v in res.x]
    scale = lcm(*(f.denominator for f in fracs))
    ints = [int(f * scale) for f in fracs]
    weights = tuple(ints[:N])
    theta = ints[N]
    if theta <= 0:
        return None
    for x in positive:
        if sum(weights[i] * ((x >> i) & 1) for i in range(N)) < theta:
            return None
    for x in negative:
        if sum(weights[i] * ((x >> i) & 1) for i in range(N)) >= theta:
            return None
    pts = {x for x in range(ROWS) if sum(weights[i] * ((x >> i) & 1) for i in range(N)) >= theta}
    return {"weights": weights, "theta": theta, "points": pts}


def merge_block(name, error_set):
    cubes = maximal_cubes(error_set)
    selected = cover(cubes, error_set)
    gates = [gate(c) for c in selected]
    before = (len(gates), sum(len(g["weights"]) for g in gates) + len(gates))
    negative = set(range(ROWS)) - error_set
    merges = 0
    changed = True
    while changed:
        changed = False
        for i in range(len(gates)):
            for j in range(i + 1, len(gates)):
                cand = lp_merge(gates[i], gates[j], negative)
                if cand is None:
                    continue
                old_fan = len(gates[i]["weights"]) + len(gates[j]["weights"])
                new_fan = sum(1 for w in cand["weights"] if w)
                if new_fan + 1 > old_fan + 2:
                    continue
                gates[i] = cand
                gates.pop(j)
                merges += 1
                changed = True
                break
            if changed:
                break
    after = (len(gates), sum(len(g["weights"]) for g in gates) + len(gates))
    print(f"{name}: cubes={len(selected)} before={before} merges={merges} after={after}", flush=True)
    return before, after


def main():
    start = time.perf_counter()
    # 4-bit LT and GT over (a0..a3, b0..b3), a=x&15, b=(x>>4)&15
    lt = {x for x in range(ROWS) if (x & 15) < ((x >> 4) & 15)}
    gt = {x for x in range(ROWS) if (x & 15) > ((x >> 4) & 15)}
    before_lt, after_lt = merge_block("LT4", lt)
    before_gt, after_gt = merge_block("GT4", gt)
    print("time", round(time.perf_counter() - start, 2), flush=True)


if __name__ == "__main__":
    main()
