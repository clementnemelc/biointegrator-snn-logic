"""Phase 1 next step: 4-bit ALU flat RCG + LP merge.

Starts from the flat cube cover (76 cubes, 475 synapses, T=3) and tries to
replace pairs of cube gates by one threshold gate (section 4.3), accepting only
when the integerised gate verifies on all 1024 rows and synapses do not grow.
"""

from __future__ import annotations

import json
import math
import sys
import time
from collections import Counter
from fractions import Fraction
from math import lcm
from pathlib import Path

import numpy as np
from scipy.optimize import linprog

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from biointegrator.bench.tasks import ReadoutMode
from biointegrator.core.network import Network
from biointegrator.core.neuron import Role
from biointegrator.core.synapse import SynapseOrigin
from rcg_alu4 import (
    G,
    PATTERNS,
    TASK,
    cube_gate,
    greedy_cover,
    maximal_cubes,
    milp_cover,
)

N = 10
M = 4
ROWS = 1024


def bits(x: int) -> tuple[int, ...]:
    return tuple((x >> index) & 1 for index in range(N))


def gate_from_cube(mask: int, value: int) -> dict:
    literals, theta = cube_gate(mask, value)
    weights = [0] * N
    for index, weight in literals:
        weights[index] = weight
    weights = tuple(weights)
    points = {
        x for x in PATTERNS
        if sum(weights[i] * bits(x)[i] for i in range(N)) >= theta
    }
    return {"weights": weights, "theta": theta, "points": points, "kind": "cube"}


def lp_merge(left: dict, right: dict, negative: set[int]):
    positive = left["points"] | right["points"]
    rows = []
    for x in positive:
        rows.append([-bits(x)[i] for i in range(N)] + [1])
    for x in negative:
        rows.append([bits(x)[i] for i in range(N)] + [-1])
    result = linprog(
        c=np.zeros(N + 1),
        A_ub=np.array(rows, dtype=float),
        b_ub=-np.ones(len(rows)),
        bounds=[(-10, 10)] * (N + 1),
        method="highs",
    )
    if not result.success:
        return None
    fracs = [Fraction(float(value)).limit_denominator(1000) for value in result.x]
    scale = lcm(*(fraction.denominator for fraction in fracs))
    integers = [int(fraction * scale) for fraction in fracs]
    weights = tuple(integers[:N])
    theta = integers[N]
    if theta <= 0:
        return None
    for x in positive:
        if sum(weights[i] * bits(x)[i] for i in range(N)) < theta:
            return None
    for x in negative:
        if sum(weights[i] * bits(x)[i] for i in range(N)) >= theta:
            return None
    points = {
        x for x in PATTERNS
        if sum(weights[i] * bits(x)[i] for i in range(N)) >= theta
    }
    if not positive <= points:
        return None
    return {"weights": weights, "theta": theta, "points": points, "kind": "lp"}


def merge_bit(cubes, error_set, time_limit=180.0):
    gates = [gate_from_cube(*cube) for cube in cubes]
    negative = set(PATTERNS) - error_set
    start = time.perf_counter()
    merges = 0
    while time.perf_counter() - start < time_limit:
        best = None
        for i in range(len(gates)):
            for j in range(i + 1, len(gates)):
                left, right = gates[i], gates[j]
                if left["points"] <= right["points"] or right["points"] <= left["points"]:
                    best = (i, j, None, -1)
                    break
                candidate = lp_merge(left, right, negative)
                if candidate is None:
                    continue
                old_fan = sum(1 for w in left["weights"] if w) + sum(
                    1 for w in right["weights"] if w
                )
                new_fan = sum(1 for w in candidate["weights"] if w)
                if new_fan + 1 > old_fan + 2:
                    continue
                score = new_fan + 1 - (old_fan + 2)
                if best is None or score < best[3]:
                    best = (i, j, candidate, score)
            if best is not None and best[2] is None:
                break
        if best is None:
            break
        i, j, candidate, _ = best
        if candidate is None:
            if gates[i]["points"] <= gates[j]["points"]:
                gates.pop(i)
            else:
                gates.pop(j)
        else:
            gates[i] = candidate
            gates.pop(j)
        merges += 1
    changed = True
    while changed:
        changed = False
        for i in range(len(gates)):
            others = [g for k, g in enumerate(gates) if k != i]
            covered = set().union(*(g["points"] for g in others)) if others else set()
            if error_set <= covered:
                gates.pop(i)
                changed = True
                break
    return gates, merges


def build_network(selected_by_bit):
    net = Network(seed=0, name="rcg_alu4_lp_merge")
    inputs = [net.add_neuron(0, Role.INPUT, threshold=0.5, label=f"In{i}") for i in range(N)]
    hidden_by_bit = {}
    for bit in range(M):
        hidden_by_bit[bit] = []
        for gate in selected_by_bit[bit]:
            hidden = net.add_neuron(
                1, Role.HIDDEN, threshold=gate["theta"], label=f"G{bit}_{len(net.neurons)}"
            )
            hidden_by_bit[bit].append(hidden.id)
            for index, weight in enumerate(gate["weights"]):
                if weight:
                    net.connect(
                        inputs[index], hidden.id, abs(weight), delay=1,
                        sign=1 if weight > 0 else -1, origin=SynapseOrigin.HANDWIRED,
                    )
    for bit in range(M):
        output = net.add_neuron(2, Role.OUTPUT, threshold=1.0, label=f"Out{bit}")
        for hidden_id in hidden_by_bit[bit]:
            net.connect(hidden_id, output.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)
    return net


def main() -> None:
    start = time.perf_counter()
    baseline = {}
    merged = {}
    for bit in range(M):
        error_set = {x for x in PATTERNS if G[x, bit] == 1}
        cubes = maximal_cubes(error_set)
        selected = milp_cover(cubes, error_set) or greedy_cover(cubes, error_set)
        baseline[bit] = selected
        gates, merges = merge_bit(selected, error_set)
        merged[bit] = gates
        print(
            f"P{bit}: cubes={len(selected)} -> gates={len(gates)} (merges={merges})",
            flush=True,
        )

    base_net = build_network({bit: [gate_from_cube(*c) for c in baseline[bit]] for bit in range(M)})
    base_ev = TASK.evaluate(base_net, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    print(
        f"baseline: gates={sum(len(v) for v in baseline.values()) + M} "
        f"neurons={base_net.n_neurons} synapses={base_net.n_synapses} "
        f"bit={base_ev.mean_bit_accuracy:.4f} case={base_ev.case_accuracy:.4f}",
        flush=True,
    )

    net = build_network(merged)
    ev = TASK.evaluate(net, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    elapsed = time.perf_counter() - start
    total_hidden = sum(len(v) for v in merged.values())
    weights = [abs(w) for gates in merged.values() for g in gates for w in g["weights"] if w]
    max_weight = max(weights)
    max_theta = max(g["theta"] for gates in merged.values() for g in gates)
    weight_bits = 1 + math.ceil(math.log2(max_weight + 1))
    fan_in = Counter(sum(1 for w in g["weights"] if w) for gates in merged.values() for g in gates)
    print(
        f"LP-merged: gates={total_hidden + M} neurons={net.n_neurons} synapses={net.n_synapses} "
        f"bit={ev.mean_bit_accuracy:.4f} case={ev.case_accuracy:.4f} "
        f"max|w|={max_weight} max_theta={max_theta} weight_bits={weight_bits} "
        f"time={elapsed:.2f}s",
        flush=True,
    )
    print(f"fan-in={dict(sorted(fan_in.items()))}", flush=True)

    out = Path("_v2_smoke/rcg_alu4_lp_merge")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "phase": "1-flat-lp-merge",
        "alu": "4-bit ADD/AND/OR/XOR, 2-bit select",
        "n_inputs": N,
        "n_outputs": M,
        "rows": ROWS,
        "per_bit": [
            {"cubes": len(baseline[bit]), "merged": len(merged[bit])}
            for bit in range(M)
        ],
        "hidden_gates": total_hidden,
        "gates": total_hidden + M,
        "neurons": net.n_neurons,
        "synapses": net.n_synapses,
        "depth": 3,
        "T_min": 3,
        "engine_bit": ev.mean_bit_accuracy,
        "engine_case": ev.case_accuracy,
        "max_weight": max_weight,
        "max_theta": max_theta,
        "weight_bits": weight_bits,
        "fan_in": dict(sorted(fan_in.items())),
        "runtime_seconds": elapsed,
    }
    (out / "result.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"saved {out / 'result.json'}", flush=True)


if __name__ == "__main__":
    main()
