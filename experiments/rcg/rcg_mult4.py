"""RCG (residual coverage growth) applied to the 4x4 multiplier.

The teacher is the 4x4 truth table; the initial network is the constant-0 network.
For each output bit the error set is the bit's 1-set, and section 4 of the RCG
spec gives:

* maximal cubes of E (4.2);
* greedy cube cover (4.2);
* MILP minimum cube cover (4.4);
* patch assembly as OR of cube gates (4.5).

A cube with literals ``x_i = value_i`` is implemented as a threshold gate with
weight +1 for ``value_i = 1``, -1 for ``value_i = 0``, and threshold equal to the
number of positive literals (this is the correct threshold; the spec's ``theta = k``
is wrong for negative literals).
"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from biointegrator.bench.tasks import ReadoutMode, multiplier_task
from biointegrator.core.network import Network
from biointegrator.core.neuron import Role
from biointegrator.core.synapse import SynapseOrigin
from biointegrator.io.export import export_network
from biointegrator.io.schema import network_from_document, read_document

N = 8
TASK = multiplier_task(4)
PATTERNS = list(range(1 << N))


def table() -> np.ndarray:
    g = np.zeros((1 << N, 8), dtype=int)
    for inputs, targets in TASK.patterns:
        x = sum(int(bit) << index for index, bit in enumerate(inputs))
        g[x] = [int(bit) for bit in targets]
    return g


G = table()


def points(mask: int, value: int):
    free = (~mask) & ((1 << N) - 1)
    sub = free
    while True:
        yield value | sub
        if sub == 0:
            break
        sub = (sub - 1) & free


def maximal_cubes(error_set: set[int]) -> list[tuple[int, int]]:
    cubes: set[tuple[int, int]] = set()
    for x in error_set:
        mask = (1 << N) - 1
        value = x
        changed = True
        while changed:
            changed = False
            for index in range(N):
                if not (mask >> index) & 1:
                    continue
                new_mask = mask & ~(1 << index)
                new_value = value & new_mask
                if all(point in error_set for point in points(new_mask, new_value)):
                    mask, value = new_mask, new_value
                    changed = True
        cubes.add((mask, value))
    # Remove cubes contained in another cube.
    ordered = sorted(cubes, key=lambda item: (item[0].bit_count(), item[0], item[1]))
    kept: list[tuple[int, int]] = []
    for cube in ordered:
        if any((cube[0] & other[0]) == other[0] and (cube[1] & other[0]) == other[1]
               for other in kept):
            continue
        kept.append(cube)
    return kept


def cube_points_set(mask: int, value: int) -> set[int]:
    return set(points(mask, value))


def greedy_cover(cubes: list[tuple[int, int]], error_set: set[int]):
    uncovered = set(error_set)
    selected = []
    cover_map = {cube: cube_points_set(*cube) & error_set for cube in cubes}
    while uncovered:
        best = max(
            cubes,
            key=lambda cube: (
                len(cover_map[cube] & uncovered),
                -cube[0].bit_count(),
                -cube[0],
                -cube[1],
            ),
        )
        gain = cover_map[best] & uncovered
        if not gain:
            break
        selected.append(best)
        uncovered -= gain
    return selected


def milp_cover(cubes: list[tuple[int, int]], error_set: set[int]):
    error = sorted(error_set)
    cover = [cube_points_set(*cube) & error_set for cube in cubes]
    rows = []
    for x in error:
        row = [-1.0 if x in cover[i] else 0.0 for i in range(len(cubes))]
        rows.append(row)
    result = milp(
        c=np.ones(len(cubes)),
        constraints=LinearConstraint(np.array(rows), -np.inf * np.ones(len(rows)), -np.ones(len(rows))),
        integrality=np.ones(len(cubes)),
        bounds=Bounds(np.zeros(len(cubes)), np.ones(len(cubes))),
        options={"time_limit": 20.0},
    )
    if not result.success:
        return None
    return [cubes[i] for i, value in enumerate(result.x) if value > 0.5]


def gate_params(mask: int, value: int):
    literals = [(index, (value >> index) & 1) for index in range(N) if (mask >> index) & 1]
    positive = sum(1 for _index, bit in literals if bit == 1)
    weights = [(index, 1 if bit == 1 else -1) for index, bit in literals]
    return weights, positive


def build_network(selected_by_bit: dict[int, list[tuple[int, int]]]) -> Network:
    net = Network(seed=0, name="rcg_multiplier4x4")
    inputs = [net.add_neuron(0, Role.INPUT, threshold=0.5, label=f"In{i}") for i in range(N)]
    cube_gate: dict[tuple[int, int], int] = {}
    for bit in range(8):
        for cube in selected_by_bit[bit]:
            if cube in cube_gate:
                continue
            weights, threshold = gate_params(*cube)
            if threshold <= 0:
                raise ValueError(f"cube with threshold 0 is not representable: {cube}")
            gate = net.add_neuron(1, Role.HIDDEN, threshold=threshold, label=f"C{len(cube_gate)}")
            cube_gate[cube] = gate.id
            for index, weight in weights:
                net.connect(
                    inputs[index], gate.id, abs(weight), delay=1,
                    sign=1 if weight > 0 else -1, origin=SynapseOrigin.HANDWIRED,
                )
    outputs = []
    for bit in range(8):
        output = net.add_neuron(2, Role.OUTPUT, threshold=1.0, label=f"Out{bit}")
        outputs.append(output)
        for cube in selected_by_bit[bit]:
            net.connect(
                cube_gate[cube], output.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED
            )
    return net


def main() -> None:
    selected_by_bit: dict[int, list[tuple[int, int]]] = {}
    total_gates = 0
    for bit in range(8):
        error_set = {x for x in PATTERNS if G[x, bit] == 1}
        cubes = maximal_cubes(error_set)
        greedy = greedy_cover(cubes, error_set)
        exact = milp_cover(cubes, error_set)
        selected = exact if exact is not None and len(exact) <= len(greedy) else greedy
        selected_by_bit[bit] = selected
        total_gates += len(selected)
        print(
            f"P{bit}: |E|={len(error_set)} cubes={len(cubes)} "
            f"greedy={len(greedy)} milp={len(exact) if exact is not None else 'fail'} "
            f"selected={len(selected)}",
            flush=True,
        )

    unique_cubes = len({cube for cubes in selected_by_bit.values() for cube in cubes})
    network = build_network(selected_by_bit)
    evaluation = TASK.evaluate(network, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    print(
        f"total cube gates={total_gates} unique={unique_cubes} "
        f"neurons={network.n_neurons} synapses={network.n_synapses} "
        f"bit={evaluation.mean_bit_accuracy:.4f} case={evaluation.case_accuracy:.4f}",
        flush=True,
    )

    # Per-bit synapse count.
    for bit in range(8):
        cubes = selected_by_bit[bit]
        fan = sum(cube[0].bit_count() for cube in cubes)
        print(f"  P{bit}: cubes={len(cubes)} cube_fan_in={fan} OR_fan_in={len(cubes)}", flush=True)

    out = Path("_v2_smoke/rcg_mult4")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "method": "rcg_cube_milp",
        "n_inputs": N,
        "per_bit": {
            str(bit): [
                {
                    "mask": cube[0],
                    "value": cube[1],
                    "weights": gate_params(*cube)[0],
                    "threshold": gate_params(*cube)[1],
                }
                for cube in selected_by_bit[bit]
            ]
            for bit in range(8)
        },
        "gates": total_gates + 8,
        "cube_gates": total_gates,
        "unique_cube_gates": unique_cubes,
        "neurons": network.n_neurons,
        "synapses": network.n_synapses,
        "engine_bit": evaluation.mean_bit_accuracy,
        "engine_case": evaluation.case_accuracy,
        "T_min": 3,
    }
    (out / "network.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    export_network(
        network,
        out / "network_v2.json",
        notes=[
            "RCG cube cover of the 4x4 multiplier",
            "initial network = constant 0; E = 1-set per output bit",
            "maximal cubes + greedy/MILP minimum cover + OR assembly",
            "cube gate: weights +/-1, threshold = number of positive literals",
            "T_min = 3 algorithmic ticks",
        ],
    )
    reloaded = network_from_document(read_document(out / "network_v2.json"))
    round_trip = TASK.evaluate(reloaded, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    print(
        f"exported {out / 'network_v2.json'} | re-imported bit={round_trip.mean_bit_accuracy:.4f} "
        f"case={round_trip.case_accuracy:.4f}",
        flush=True,
    )


if __name__ == "__main__":
    main()
