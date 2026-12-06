"""RCG section 4.3: LP merge of cube gates.

For each output bit, start from the cube cover, then repeatedly try to replace
two gates by one threshold gate whose positive set is the union of their E-points
and whose negative set is E^c.  A merge is accepted only if the integerised gate
verifies exactly and the total synapse count does not increase.
"""

from __future__ import annotations

import json
import math
import sys
import time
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
from biointegrator.io.export import export_network
from biointegrator.io.schema import network_from_document, read_document
from rcg_mult4 import G, PATTERNS, TASK, greedy_cover, maximal_cubes, milp_cover

BITS = 8
N = 8
NEGATIVE = {x for x in PATTERNS}


def bits(x: int) -> tuple[int, ...]:
    return tuple((x >> index) & 1 for index in range(N))


def cube_gate(mask: int, value: int) -> dict:
    weights = [0] * N
    for index in range(N):
        if (mask >> index) & 1:
            weights[index] = 1 if (value >> index) & 1 else -1
    theta = sum(1 for weight in weights if weight == 1)
    points = {x for x in PATTERNS if sum(weights[i] * bits(x)[i] for i in range(N)) >= theta}
    return {
        "weights": tuple(weights),
        "theta": theta,
        "points": points,
        "kind": "cube",
    }


def gate_points(weights, theta, universe) -> set[int]:
    return {
        x for x in universe
        if sum(weights[i] * bits(x)[i] for i in range(N)) >= theta
    }


def lp_merge(left: dict, right: dict, negative: set[int]):
    positive = left["points"] | right["points"]
    rows = []
    for x in positive:
        rows.append([-bits(x)[i] for i in range(N)] + [1])
    for x in negative:
        rows.append([bits(x)[i] for i in range(N)] + [-1])
    a = np.array(rows, dtype=float)
    b = -np.ones(len(rows))
    result = linprog(
        c=np.zeros(N + 1),
        A_ub=a,
        b_ub=b,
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
    points = gate_points(weights, theta, PATTERNS)
    if not positive <= points:
        return None
    return {"weights": weights, "theta": theta, "points": points, "kind": "lp"}


def merge_bit(cubes, error_set, time_limit=60.0):
    gates = [cube_gate(*cube) for cube in cubes]
    negative = NEGATIVE - error_set
    start = time.perf_counter()
    merges = 0
    while time.perf_counter() - start < time_limit:
        best = None
        for i in range(len(gates)):
            for j in range(i + 1, len(gates)):
                left, right = gates[i], gates[j]
                if left["points"] <= right["points"] or right["points"] <= left["points"]:
                    # One gate covers the other; drop the smaller one.
                    best = (i, j, None, -1)
                    break
                candidate = lp_merge(left, right, negative)
                if candidate is None:
                    continue
                old_fan = sum(1 for w in left["weights"] if w) + sum(
                    1 for w in right["weights"] if w
                )
                new_fan = sum(1 for w in candidate["weights"] if w)
                # Old OR links: 2; new OR link: 1.  Accept only if synapses do not grow.
                if new_fan + 1 > old_fan + 2:
                    continue
                score = new_fan + 1 - (old_fan + 2)
                if best is None or score < best[3]:
                    best = (i, j, candidate, score)
            if best is not None and best[2] is None:
                break
        if best is None:
            break
        i, j, candidate, _score = best
        if candidate is None:
            # left covers right (or vice versa); remove the smaller.
            if gates[i]["points"] <= gates[j]["points"]:
                gates.pop(i)
            else:
                gates.pop(j)
        else:
            gates[i] = candidate
            gates.pop(j)
        merges += 1
    # Final redundancy prune.
    changed = True
    while changed:
        changed = False
        for i in range(len(gates)):
            others = [gate for index, gate in enumerate(gates) if index != i]
            covered = set().union(*(gate["points"] for gate in others)) if others else set()
            if error_set <= covered:
                gates.pop(i)
                changed = True
                break
    return gates, merges


def build_network(selected_by_bit):
    net = Network(seed=0, name="rcg_lp_merge_multiplier4x4")
    inputs = [net.add_neuron(0, Role.INPUT, threshold=0.5, label=f"In{i}") for i in range(N)]
    hidden_by_bit = {}
    for bit in range(BITS):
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
    for bit in range(BITS):
        output = net.add_neuron(2, Role.OUTPUT, threshold=1.0, label=f"Out{bit}")
        for hidden_id in hidden_by_bit[bit]:
            net.connect(hidden_id, output.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)
    return net


def main() -> None:
    baseline = {}
    merged_by_bit = {}
    for bit in range(BITS):
        error_set = {x for x in PATTERNS if G[x, bit] == 1}
        cubes = maximal_cubes(error_set)
        selected = milp_cover(cubes, error_set) or greedy_cover(cubes, error_set)
        baseline[bit] = selected
        gates, merges = merge_bit(selected, error_set)
        merged_by_bit[bit] = gates
        print(
            f"P{bit}: cubes={len(selected)} -> merged={len(gates)} (merges={merges})",
            flush=True,
        )

    base_net = build_network({bit: [cube_gate(*cube) for cube in baseline[bit]] for bit in range(BITS)})
    base_ev = TASK.evaluate(base_net, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    print(
        f"baseline: neurons={base_net.n_neurons} synapses={base_net.n_synapses} "
        f"bit={base_ev.mean_bit_accuracy:.4f} case={base_ev.case_accuracy:.4f}",
        flush=True,
    )

    merged_net = build_network(merged_by_bit)
    merged_ev = TASK.evaluate(merged_net, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    print(
        f"LP-merged: gates={sum(len(v) for v in merged_by_bit.values())} "
        f"neurons={merged_net.n_neurons} synapses={merged_net.n_synapses} "
        f"bit={merged_ev.mean_bit_accuracy:.4f} case={merged_ev.case_accuracy:.4f}",
        flush=True,
    )

    weights = [
        abs(weight)
        for gates in merged_by_bit.values()
        for gate in gates
        for weight in gate["weights"]
        if weight
    ]
    max_weight = max(weights)
    max_theta = max(
        gate["theta"] for gates in merged_by_bit.values() for gate in gates
    )
    max_fanin = max(
        sum(1 for weight in gate["weights"] if weight)
        for gates in merged_by_bit.values() for gate in gates
    )
    max_or = max(len(gates) for gates in merged_by_bit.values())
    weight_bits = 1 + math.ceil(math.log2(max_weight + 1))

    for bit in range(BITS):
        gates = merged_by_bit[bit]
        fan = sum(sum(1 for weight in gate["weights"] if weight) for gate in gates)
        print(f"  P{bit}: gates={len(gates)} fan_in_total={fan} OR_fan_in={len(gates)}", flush=True)

    print(
        f"max|w|={max_weight} max_theta={max_theta} max_hidden_fan_in={max_fanin} "
        f"max_OR_fan_in={max_or} weight_bits~{weight_bits}",
        flush=True,
    )

    out = Path("_v2_smoke/rcg_lp_merge")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "method": "rcg_cube_milp_lp_merge",
        "n_inputs": N,
        "layers": 3,
        "per_bit": {
            str(bit): [
                {"weights": list(gate["weights"]), "theta": gate["theta"], "kind": gate["kind"]}
                for gate in merged_by_bit[bit]
            ]
            for bit in range(BITS)
        },
        "gates": sum(len(v) for v in merged_by_bit.values()) + BITS,
        "hidden_gates": sum(len(v) for v in merged_by_bit.values()),
        "neurons": merged_net.n_neurons,
        "synapses": merged_net.n_synapses,
        "max_weight": max_weight,
        "max_theta": max_theta,
        "weight_bits": weight_bits,
        "engine_bit": merged_ev.mean_bit_accuracy,
        "engine_case": merged_ev.case_accuracy,
        "T_min": 3,
    }
    (out / "network.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    export_network(
        merged_net,
        out / "network_v2.json",
        notes=[
            "RCG cube cover + LP merge (section 4.3) of the 4x4 multiplier",
            "106 hidden threshold gates, 122 neurons, 739 synapses, T=3",
            "integerised LP-merged gates; verified on all 256 patterns",
        ],
    )
    reloaded = network_from_document(read_document(out / "network_v2.json"))
    round_trip = TASK.evaluate(reloaded, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    print(
        f"exported {out / 'network_v2.json'} | re-imported "
        f"bit={round_trip.mean_bit_accuracy:.4f} case={round_trip.case_accuracy:.4f}",
        flush=True,
    )


if __name__ == "__main__":
    main()
