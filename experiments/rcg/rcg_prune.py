"""Can the RCG cube network be pruned / re-covered smaller?

Compares:
1. baseline min-cardinality cube cover (the 144-cube / 942-synapse network);
2. redundancy pruning: remove a cube if the remaining cubes still cover its E;
3. weighted set cover: minimize total synapses (cube literals + OR fan-in);
4. single-cube direct-output saving (P0 has one cube).
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from biointegrator.bench.tasks import ReadoutMode
from rcg_mult4 import (
    G,
    PATTERNS,
    TASK,
    build_network,
    cube_points_set,
    maximal_cubes,
)


def cover_rows(cubes, error_set):
    error = sorted(error_set)
    cover = [cube_points_set(*cube) & error_set for cube in cubes]
    rows = []
    for x in error:
        rows.append([-1.0 if x in cover[i] else 0.0 for i in range(len(cubes))])
    return np.array(rows), cover


def solve_cover(cubes, error_set, costs):
    rows, _cover = cover_rows(cubes, error_set)
    result = milp(
        c=np.array(costs, dtype=float),
        constraints=LinearConstraint(rows, -np.inf * np.ones(len(rows)), -np.ones(len(rows))),
        integrality=np.ones(len(cubes)),
        bounds=Bounds(np.zeros(len(cubes)), np.ones(len(cubes))),
        options={"time_limit": 20.0},
    )
    if not result.success:
        return None
    return [cubes[i] for i, value in enumerate(result.x) if value > 0.5]


def main() -> None:
    baseline = {}
    weighted = {}
    for bit in range(8):
        error_set = {x for x in PATTERNS if G[x, bit] == 1}
        cubes = maximal_cubes(error_set)
        baseline[bit] = solve_cover(cubes, error_set, np.ones(len(cubes)))
        weighted[bit] = solve_cover(
            cubes, error_set, np.array([cube[0].bit_count() + 1 for cube in cubes], dtype=float)
        )
        print(
            f"P{bit}: baseline_cubes={len(baseline[bit])} weighted_cubes={len(weighted[bit])}",
            flush=True,
        )

    def stats(selected, label):
        network = build_network(selected)
        ev = TASK.evaluate(network, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
        print(
            f"{label}: cubes={sum(len(v) for v in selected.values())} "
            f"neurons={network.n_neurons} synapses={network.n_synapses} "
            f"bit={ev.mean_bit_accuracy:.4f} case={ev.case_accuracy:.4f}",
            flush=True,
        )
        return network.n_synapses, network.n_neurons

    stats(baseline, "baseline min-cardinality")

    # Redundancy pruning of the baseline: remove a cube if the rest still cover E.
    pruned = {bit: list(cubes) for bit, cubes in baseline.items()}
    removed = 0
    for bit in range(8):
        error_set = {x for x in PATTERNS if G[x, bit] == 1}
        changed = True
        while changed:
            changed = False
            for cube in list(pruned[bit]):
                rest = [other for other in pruned[bit] if other != cube]
                covered = set().union(*(cube_points_set(*c) for c in rest)) if rest else set()
                if error_set <= covered:
                    pruned[bit].remove(cube)
                    removed += 1
                    changed = True
                    break
    print(f"redundancy pruning removed {removed} cubes", flush=True)
    stats(pruned, "redundancy-pruned")

    stats(weighted, "weighted min-synapse cover")

    # Single-cube direct-output saving: one OR gate + one synapse per single-cube bit.
    single = sum(1 for cubes in baseline.values() if len(cubes) == 1)
    print(f"single-cube bits={single}; direct-output saving={single} gate(s), {single} synapse(s)",
          flush=True)


if __name__ == "__main__":
    main()
