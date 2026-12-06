"""Phase 1 calibration: decomposed 4-bit ALU.

Decomposition:
  decode is implicit in the mux terms;
  4 op subnets (ADD/AND/OR/XOR) on A,B (8 inputs);
  4:1 mux per output bit, implemented as four op-gated AND terms + OR.

Depth: input -> subnet cube -> subnet OR -> mux AND -> mux OR = 4 layers, T=4.
"""

from __future__ import annotations

import json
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

OP_NAMES = ["ADD", "AND", "OR", "XOR"]
N_ALU = 10
M = 4
ROWS = 1024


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


G = np.array([[((alu(x) >> bit) & 1) for bit in range(M)] for x in range(ROWS)], dtype=int)
PATTERNS = list(zip(
    [tuple((x >> i) & 1 for i in range(N_ALU)) for x in range(ROWS)],
    [tuple(int(v) for v in G[x]) for x in range(ROWS)],
))
TASK = Task(
    name="alu4_decomposed",
    n_inputs=N_ALU,
    n_outputs=M,
    patterns=PATTERNS,
    readout_ticks=5,
    ticks=5,
    readout_mode=ReadoutMode.ANY_TICK,
)

N = 8  # subnet input width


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


def milp_cover(cubes, error_set):
    error = sorted(error_set)
    cover = [cube_points_set(*cube) & error_set for cube in cubes]
    rows = [[-1.0 if x in cover[i] else 0.0 for i in range(len(cubes))] for x in error]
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


def cube_gate(mask: int, value: int):
    weights = []
    for index in range(N):
        if (mask >> index) & 1:
            weights.append((index, 1 if (value >> index) & 1 else -1))
    threshold = sum(1 for _index, weight in weights if weight == 1)
    return weights, threshold


def op_result(op: int, x: int) -> int:
    a = x & 0xF
    b = (x >> 4) & 0xF
    if op == 0:
        return (a + b) & 0xF
    if op == 1:
        return a & b
    if op == 2:
        return a | b
    return a ^ b


def build_network(subnets):
    net = Network(seed=0, name="rcg_alu4_decomposed")
    inputs = [net.add_neuron(0, Role.INPUT, threshold=0.5, label=f"In{i}") for i in range(N_ALU)]
    subnet_out = {}
    gates = 0
    for op in range(4):
        for bit in range(M):
            cube_ids = []
            for cube in subnets[op][bit]:
                weights, threshold = cube_gate(*cube)
                gate = net.add_neuron(1, Role.HIDDEN, threshold=threshold, label=f"S{op}_{bit}_{gates}")
                gates += 1
                for index, weight in weights:
                    net.connect(
                        inputs[index], gate.id, abs(weight), delay=1,
                        sign=1 if weight > 0 else -1, origin=SynapseOrigin.HANDWIRED,
                    )
                cube_ids.append(gate.id)
            out = net.add_neuron(2, Role.HIDDEN, threshold=1.0, label=f"O{op}_{bit}")
            gates += 1
            for cube_id in cube_ids:
                net.connect(cube_id, out.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)
            subnet_out[(op, bit)] = out.id

    mux_terms = {}
    for bit in range(M):
        terms = []
        for op in range(4):
            term = net.add_neuron(3, Role.HIDDEN, threshold=1 + bin(op).count("1"), label=f"M{bit}_{op}")
            gates += 1
            net.connect(subnet_out[(op, bit)], term.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)
            for op_bit in range(2):
                weight = 1 if (op >> op_bit) & 1 else -1
                net.connect(
                    inputs[8 + op_bit], term.id, 1.0, delay=3,
                    sign=1 if weight > 0 else -1, origin=SynapseOrigin.HANDWIRED,
                )
            terms.append(term.id)
        output = net.add_neuron(4, Role.OUTPUT, threshold=1.0, label=f"Out{bit}")
        gates += 1
        for term in terms:
            net.connect(term, output.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)
    return net, gates


def main() -> None:
    start = time.perf_counter()
    subnets = {}
    subnet_stats = []
    for op in range(4):
        bits = []
        for bit in range(M):
            error_set = {x for x in range(256) if (op_result(op, x) >> bit) & 1}
            cubes = maximal_cubes(error_set)
            greedy = greedy_cover(cubes, error_set)
            exact = milp_cover(cubes, error_set)
            selected = exact if exact is not None and len(exact) <= len(greedy) else greedy
            bits.append(selected)
            subnet_stats.append((op, bit, len(error_set), len(cubes), len(selected)))
        subnets[op] = bits
        print(f"{OP_NAMES[op]}: cubes per bit={[len(bits[b]) for b in range(M)]}", flush=True)

    net, gates = build_network(subnets)
    ev = TASK.evaluate(net, ticks=5, readout_ticks=5, mode=ReadoutMode.ANY_TICK)
    elapsed = time.perf_counter() - start

    cubes_total = sum(len(bits) for op in subnets.values() for bits in op)
    cube_synapses = sum(cube[0].bit_count() for op in subnets.values() for bits in op for cube in bits)
    or_synapses = sum(len(bits) for op in subnets.values() for bits in op)
    mux_term_synapses = 4 * M * 3
    mux_or_synapses = 4 * M
    synapses = cube_synapses + or_synapses + mux_term_synapses + mux_or_synapses
    fan_in = Counter(cube[0].bit_count() for op in subnets.values() for bits in op for cube in bits)

    print(
        f"decomposed: gates={gates} neurons={net.n_neurons} synapses={synapses} "
        f"depth_layers=5 T=5 bit={ev.mean_bit_accuracy:.4f} case={ev.case_accuracy:.4f} time={elapsed:.2f}s",
        flush=True,
    )
    print(f"subnet cubes={cubes_total} subnet OR={16} mux AND={16} mux OR={4}", flush=True)
    print(f"cube fan-in={dict(sorted(fan_in.items()))}", flush=True)
    for op in range(4):
        print(f"  {OP_NAMES[op]}: cubes={sum(len(subnets[op][b]) for b in range(M))} gates={sum(len(subnets[op][b]) for b in range(M)) + M}", flush=True)

    out = Path("_v2_smoke/rcg_alu4_decomposed")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "phase": "1-decomposed",
        "alu": "4-bit ADD/AND/OR/XOR, 2-bit select",
        "n_inputs": N_ALU,
        "n_outputs": M,
        "rows": ROWS,
        "subnets": [
            {"op": OP_NAMES[op], "cubes": [len(subnets[op][b]) for b in range(M)]}
            for op in range(4)
        ],
        "subnet_cubes": cubes_total,
        "subnet_or": 16,
        "mux_and": 16,
        "mux_or": 4,
        "gates": gates,
        "neurons": net.n_neurons,
        "synapses": synapses,
        "depth": 5,
        "T_min": 5,
        "engine_bit": ev.mean_bit_accuracy,
        "engine_case": ev.case_accuracy,
        "weight_bits": 1,
        "fan_in": dict(sorted(fan_in.items())),
        "runtime_seconds": elapsed,
    }
    (out / "result.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"saved {out / 'result.json'}", flush=True)


if __name__ == "__main__":
    main()
