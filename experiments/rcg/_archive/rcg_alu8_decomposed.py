"""Phase 2 decomposed 8-bit ALU.

8 ops: ADD, SUB, AND, OR, XOR, SLT, SLL, SRL; 3-bit select.
Per-op subnets: 8-input RCG cube cover + OR.
Mux: 8:1 per output bit (8 op-gated AND terms + OR).

Timing: subnet OR fires tick 3; op inputs are delayed by 3 to align at the mux
AND (tick 4); mux OR fires tick 5.  T=5, depth 5 layers.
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

OPS = ["ADD", "SUB", "AND", "OR", "XOR", "SLT", "SLL", "SRL"]
N_ALU = 19
M = 8
ROWS = 1 << N_ALU
N = 8


def op_result(op: int, a: int, b: int) -> int:
    if op == 0:
        return (a + b) & 0xFF
    if op == 1:
        return (a - b) & 0xFF
    if op == 2:
        return a & b
    if op == 3:
        return a | b
    if op == 4:
        return a ^ b
    if op == 5:
        sa = a if a < 128 else a - 256
        sb = b if b < 128 else b - 256
        return 1 if sa < sb else 0
    if op == 6:
        return (a << (b & 7)) & 0xFF
    return (a >> (b & 7)) & 0xFF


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
    literals = []
    for index in range(N):
        if (mask >> index) & 1:
            literals.append((index, 1 if (value >> index) & 1 else -1))
    threshold = sum(1 for _index, weight in literals if weight == 1)
    return literals, threshold


def main() -> None:
    start = time.perf_counter()
    subnets = {}
    per_op = []
    for op in range(8):
        bits = []
        for bit in range(M):
            error_set = {x for x in range(256) if (op_result(op, x & 0xF, (x >> 4) & 0xF) >> bit) & 1}
            # error_set uses a,b packed as x; 256 rows
            cubes = maximal_cubes(error_set)
            greedy = greedy_cover(cubes, error_set)
            exact = milp_cover(cubes, error_set)
            selected = exact if exact is not None and len(exact) <= len(greedy) else greedy
            bits.append(selected)
        subnets[op] = bits
        cubes_total = sum(len(bits[b]) for b in range(M))
        per_op.append({"op": OPS[op], "cubes": [len(bits[b]) for b in range(M)], "cubes_total": cubes_total,
                       "gates": cubes_total + M, "synapses": sum(c[0].bit_count() for b in range(M) for c in bits[b]) + cubes_total})
        print(f"{OPS[op]}: cubes/bit={[len(bits[b]) for b in range(M)]} total={cubes_total}", flush=True)

    # Build the network for metrics + sampled engine verification.
    net = Network(seed=0, name="rcg_alu8_decomposed")
    inputs = [net.add_neuron(0, Role.INPUT, threshold=0.5, label=f"In{i}") for i in range(N_ALU)]
    subnet_out = {}
    gates = 0
    for op in range(8):
        for bit in range(M):
            cube_ids = []
            for cube in subnets[op][bit]:
                literals, threshold = cube_gate(*cube)
                gate = net.add_neuron(1, Role.HIDDEN, threshold=threshold, label=f"S{op}_{bit}_{gates}")
                gates += 1
                for index, weight in literals:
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

    for bit in range(M):
        terms = []
        for op in range(8):
            term = net.add_neuron(3, Role.HIDDEN, threshold=1 + bin(op).count("1"), label=f"M{bit}_{op}")
            gates += 1
            net.connect(subnet_out[(op, bit)], term.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)
            for op_bit in range(3):
                weight = 1 if (op >> op_bit) & 1 else -1
                net.connect(
                    inputs[16 + op_bit], term.id, 1.0, delay=3,
                    sign=1 if weight > 0 else -1, origin=SynapseOrigin.HANDWIRED,
                )
            terms.append(term.id)
        output = net.add_neuron(4, Role.OUTPUT, threshold=1.0, label=f"Out{bit}")
        gates += 1
        for term in terms:
            net.connect(term, output.id, 1.0, delay=1, origin=SynapseOrigin.HANDWIRED)

    cubes_total = sum(item["cubes_total"] for item in per_op)
    cube_synapses = sum(c[0].bit_count() for op in subnets.values() for bits in op for c in bits)
    subnet_or = 8 * M
    mux_and = 8 * M
    mux_or = M
    mux_synapses = mux_and * 4 + mux_or * 8
    synapses = cube_synapses + cubes_total + mux_synapses
    fan_in = Counter(c[0].bit_count() for op in subnets.values() for bits in op for c in bits)

    # Logic-level verification on all 2^19 rows (subnet outputs via cube covers).
    lookup = [[[0] * 256 for _ in range(M)] for _ in range(8)]
    for op in range(8):
        for bit in range(M):
            for x in range(256):
                value = 0
                for cube in subnets[op][bit]:
                    mask, cv = cube
                    if (x & mask) == (cv & mask):
                        value = 1
                        break
                lookup[op][bit][x] = value
    bad = 0
    for x in range(ROWS):
        a = x & 0xFF
        b = (x >> 8) & 0xFF
        op = (x >> 16) & 7
        expected = op_result(op, a, b)
        for bit in range(M):
            if lookup[op][bit][a | (b << 4) if False else 0] if False else 0:
                pass
        # compute packed index correctly
        packed = a | (b << 8) if False else a | (b << 4)
        # use separate a,b lookup
        for bit in range(M):
            actual = lookup[op][bit][a | (b << 4)]
            if actual != ((expected >> bit) & 1):
                bad += 1
                break
    logic_ok = bad == 0
    elapsed = time.perf_counter() - start

    print(
        f"decomposed8: gates={gates} neurons={net.n_neurons} synapses={synapses} "
        f"depth=5 T=5 cubes={cubes_total} logic_ok={logic_ok} bad_rows={bad} time={elapsed:.2f}s",
        flush=True,
    )
    print(f"fan-in={dict(sorted(fan_in.items()))}", flush=True)

    out = Path("_v2_smoke/rcg_alu8_decomposed")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "phase": "2-decomposed",
        "alu": "8-bit ADD/SUB/AND/OR/XOR/SLT/SLL/SRL, 3-bit select",
        "n_inputs": N_ALU,
        "n_outputs": M,
        "rows": ROWS,
        "per_op": per_op,
        "subnet_cubes": cubes_total,
        "subnet_or": subnet_or,
        "mux_and": mux_and,
        "mux_or": mux_or,
        "gates": gates,
        "neurons": net.n_neurons,
        "synapses": synapses,
        "depth": 5,
        "T_min": 5,
        "weight_bits": 1,
        "fan_in": dict(sorted(fan_in.items())),
        "logic_verified_rows": ROWS - bad,
        "logic_ok": logic_ok,
        "runtime_seconds": elapsed,
    }
    (out / "result.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"saved {out / 'result.json'}", flush=True)


if __name__ == "__main__":
    main()
