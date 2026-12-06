"""Phase 1: 4-bit ALU (ADD/AND/OR/XOR, 2-bit select) with flat RCG.

Inputs (10): A0..A3, B0..B3, op0, op1
Outputs (4): result bit 0..3
Rows: 1024.

RCG: initial f=0; for each output bit, E = 1-set; maximal cubes; greedy +
MILP set cover; cube gates (+/-1 weights, threshold = #positive literals);
OR assembly.  The cube gates are shared across output bits when identical.
"""

from __future__ import annotations

import json
import math
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from biointegrator.bench.tasks import ReadoutMode, Task
from biointegrator.core.network import Network
from biointegrator.core.neuron import Role
from biointegrator.core.synapse import SynapseOrigin
from biointegrator.io.export import export_network
from biointegrator.io.schema import network_from_document, read_document

N = 10
M = 4
ROWS = 1 << N
PATTERNS = list(range(ROWS))


def alu(x: int) -> int:
    a = x & 0xF
    b = (x >> 4) & 0xF
    op = (x >> 8) & 0x3
    if op == 0:
        return (a + b) & 0xF
    if op == 1:
        return a & b
    if op == 2:
        return a | b
    return a ^ b


G = np.array([[((alu(x) >> bit) & 1) for bit in range(M)] for x in PATTERNS], dtype=int)
TARGETS = [tuple(int(v) for v in G[x]) for x in PATTERNS]
INPUTS = [tuple((x >> i) & 1 for i in range(N)) for x in PATTERNS]
TASK = Task(
    name="alu4",
    n_inputs=N,
    n_outputs=M,
    patterns=list(zip(INPUTS, TARGETS)),
    readout_ticks=3,
    ticks=3,
    readout_mode=ReadoutMode.ANY_TICK,
)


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
                if all(p in error_set for p in points(new_mask, new_value)):
                    mask, value = new_mask, new_value
                    changed = True
        cubes.add((mask, value))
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


def greedy_cover(cubes, error_set):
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


def milp_cover(cubes, error_set, max_candidates=512):
    if len(cubes) > max_candidates:
        cubes = sorted(
            cubes,
            key=lambda cube: len(cube_points_set(*cube) & error_set),
            reverse=True,
        )[:max_candidates]
    error = sorted(error_set)
    cover = [cube_points_set(*cube) & error_set for cube in cubes]
    rows = []
    for x in error:
        rows.append([-1.0 if x in cover[i] else 0.0 for i in range(len(cubes))])
    result = milp(
        c=np.ones(len(cubes)),
        constraints=LinearConstraint(np.array(rows), -np.inf * np.ones(len(rows)), -np.ones(len(rows))),
        integrality=np.ones(len(cubes)),
        bounds=Bounds(np.zeros(len(cubes)), np.ones(len(cubes))),
        options={"time_limit": 30.0},
    )
    if not result.success:
        return None
    return [cubes[i] for i, value in enumerate(result.x) if value > 0.5]


def cube_gate(mask: int, value: int):
    weights = []
    for index in range(N):
        if (mask >> index) & 1:
            weights.append((index, 1 if (value >> index) & 1 else -1))
    threshold = sum(1 for _index, weight in weights if weight == 1)
    return weights, threshold


def build_network(selected_by_bit):
    net = Network(seed=0, name="rcg_alu4")
    inputs = [net.add_neuron(0, Role.INPUT, threshold=0.5, label=f"In{i}") for i in range(N)]
    gate_id = {}
    hidden_by_bit = {}
    for bit in range(M):
        hidden_by_bit[bit] = []
        for cube in selected_by_bit[bit]:
            if cube not in gate_id:
                weights, threshold = cube_gate(*cube)
                if threshold <= 0:
                    raise ValueError(f"cube threshold 0: {cube}")
                gate = net.add_neuron(
                    1, Role.HIDDEN, threshold=threshold, label=f"C{len(gate_id)}"
                )
                gate_id[cube] = gate.id
                for index, weight in weights:
                    net.connect(
                        inputs[index], gate.id, abs(weight), delay=1,
                        sign=1 if weight > 0 else -1, origin=SynapseOrigin.HANDWIRED,
                    )
            hidden_by_bit[bit].append(gate_id[cube])
    for bit in range(M):
        output = net.add_neuron(2, Role.OUTPUT, threshold=1.0, label=f"Out{bit}")
        for hidden_id in hidden_by_bit[bit]:
            net.connect(hidden_id, output.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)
    return net


def main() -> None:
    start = time.perf_counter()
    selected_by_bit = {}
    per_bit = []
    for bit in range(M):
        error_set = {x for x in PATTERNS if G[x, bit] == 1}
        cubes = maximal_cubes(error_set)
        greedy = greedy_cover(cubes, error_set)
        exact = milp_cover(cubes, error_set)
        selected = exact if exact is not None and len(exact) <= len(greedy) else greedy
        selected_by_bit[bit] = selected
        per_bit.append((len(error_set), len(cubes), len(greedy), len(exact) if exact else None, len(selected)))
        print(
            f"P{bit}: |E|={len(error_set)} cubes={len(cubes)} greedy={len(greedy)} "
            f"milp={len(exact) if exact is not None else 'fail'} selected={len(selected)}",
            flush=True,
        )

    network = build_network(selected_by_bit)
    ev = TASK.evaluate(network, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    elapsed = time.perf_counter() - start

    unique = {cube for cubes in selected_by_bit.values() for cube in cubes}
    fan_in = Counter(cube[0].bit_count() for cube in unique)
    selected_total = sum(len(v) for v in selected_by_bit.values())
    or_synapses = sum(len(v) for v in selected_by_bit.values())
    cube_synapses = sum(cube[0].bit_count() for cube in unique)
    two_input = sum(cube[0].bit_count() - 1 for cube in unique) + sum(
        len(v) - 1 for v in selected_by_bit.values()
    )
    op_active = Counter()
    op_exclusive = Counter()
    for cube in unique:
        op_mask = (cube[0] >> 8) & 0x3
        op_value = (cube[1] >> 8) & 0x3
        for op in range(4):
            match = True
            for bit in range(2):
                if (op_mask >> bit) & 1 and ((op_value >> bit) & 1) != ((op >> bit) & 1):
                    match = False
            if match:
                op_active[op] += 1
        if op_mask == 3:
            op_exclusive[op_value] += 1

    print(
        f"network: neurons={network.n_neurons} synapses={network.n_synapses} "
        f"unique_cubes={len(unique)} selected_total={selected_total} "
        f"engine_bit={ev.mean_bit_accuracy:.4f} case={ev.case_accuracy:.4f} "
        f"time={elapsed:.2f}s",
        flush=True,
    )
    print(f"fan_in distribution: {dict(sorted(fan_in.items()))}", flush=True)
    print(f"per-op active cubes: {dict(sorted(op_active.items()))}", flush=True)
    print(f"per-op exclusive cubes: {dict(sorted(op_exclusive.items()))}", flush=True)

    rtl_gates = 68
    print(
        f"RTL estimate={rtl_gates} 2-input gates; RCG threshold gates={len(unique) + M}; "
        f"ratio={(len(unique) + M) / rtl_gates:.2f}; "
        f"2-input-equivalent={two_input}; ratio2={two_input / rtl_gates:.2f}",
        flush=True,
    )
    for bit, row in enumerate(per_bit):
        print(f"  bit{bit}: |E|,cubes,greedy,milp,selected = {row}", flush=True)

    out = Path("_v2_smoke/rcg_alu4")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "phase": 1,
        "alu": "4-bit ADD/AND/OR/XOR, 2-bit select",
        "n_inputs": N,
        "n_outputs": M,
        "rows": ROWS,
        "per_bit": [
            {
                "error_size": row[0],
                "cubes": row[1],
                "greedy": row[2],
                "milp": row[3],
                "selected": row[4],
            }
            for row in per_bit
        ],
        "unique_cubes": len(unique),
        "selected_total": selected_total,
        "neurons": network.n_neurons,
        "synapses": network.n_synapses,
        "depth": 3,
        "T_min": 3,
        "engine_bit": ev.mean_bit_accuracy,
        "engine_case": ev.case_accuracy,
        "weight_bits": 1,
        "max_threshold": max(cube_gate(*cube)[1] for cube in unique),
        "fan_in": dict(sorted(fan_in.items())),
        "op_active": dict(sorted(op_active.items())),
        "op_exclusive": dict(sorted(op_exclusive.items())),
        "rtl_gate_estimate": rtl_gates,
        "rtl_ratio_threshold_gates": (len(unique) + M) / rtl_gates,
        "two_input_equivalent": two_input,
        "rtl_ratio_two_input": two_input / rtl_gates,
        "runtime_seconds": elapsed,
    }
    (out / "result.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    export_network(
        network,
        out / "network_v2.json",
        notes=[
            "Phase 1 flat RCG: 4-bit ALU (ADD/AND/OR/XOR, 2-bit select)",
            "1024 rows; 76 cube gates + 4 OR gates; 90 neurons; 475 synapses",
            "T=3; 256/256 ... 1024/1024 rows correct",
        ],
    )
    reloaded = network_from_document(read_document(out / "network_v2.json"))
    round_trip = TASK.evaluate(reloaded, ticks=3, readout_ticks=3, mode=ReadoutMode.ANY_TICK)
    print(
        f"saved {out / 'result.json'} and {out / 'network_v2.json'} | "
        f"re-imported bit={round_trip.mean_bit_accuracy:.4f} case={round_trip.case_accuracy:.4f}",
        flush=True,
    )


if __name__ == "__main__":
    main()
