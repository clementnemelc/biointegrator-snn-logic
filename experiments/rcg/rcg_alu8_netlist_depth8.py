"""Full bit-sliced 8-bit ALU netlist with threshold gates + bitset verification.

Ops: ADD, SUB, AND, OR, XOR, SLT, SLL, SRL; 3-bit select.
Blocks:
  - 8-bit carry-lookahead adder (flat OR-of-AND carries) with SUB inversion
  - bitwise AND/OR/XOR
  - 3-stage barrel shifter for SLL/SRL
  - 3-input RCG for signed SLT
  - 8:1 mux per output bit

All gates are threshold gates:
  - cube gate: 1 gate, k synapses, output = AND of literals
  - OR gate: 1 gate, k synapses, threshold 1
  - majority3: 1 gate, 3 synapses, threshold 2

Verification is bit-parallel over all 2^19 = 524,288 rows.
"""

from __future__ import annotations

import json
import random
import sys
import time
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from biointegrator.bench.tasks import ReadoutMode, Task
from biointegrator.core.network import Network
from biointegrator.core.neuron import Role
from biointegrator.core.synapse import SynapseOrigin

N = 19
ROWS = 1 << N
OPS = ["ADD", "SUB", "AND", "OR", "XOR", "SLT", "SLL", "SRL"]


def build_bit1(n: int):
    rows = 1 << n
    bits = []
    for i in range(n):
        block = 1 << i
        period = block << 1
        pat = 0
        for start in range(0, rows, period):
            pat |= ((1 << block) - 1) << (start + block)
        bits.append(pat)
    return bits


BIT1 = build_bit1(N)
ALL = (1 << ROWS) - 1


def alu(x: int) -> int:
    a = x & 0xFF
    b = (x >> 8) & 0xFF
    op = (x >> 16) & 7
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
    return a >> (b & 7)


class Builder:
    def __init__(self):
        self.signals: list[int] = list(BIT1)  # signal id == bit index
        self.depth: list[int] = [0] * N
        self.gates: list[dict] = []
        self.gate_defs: list[dict] = []

    def _id(
        self,
        mask: int,
        depth: int,
        kind: str,
        inputs: list[int],
        fans: int,
        *,
        threshold: int = 1,
        literals: list[tuple[int, int]] | None = None,
    ) -> int:
        sid = len(self.signals)
        self.signals.append(mask)
        self.depth.append(depth)
        self.gates.append({"kind": kind, "inputs": inputs, "fans": fans})
        self.gate_defs.append(
            {
                "kind": kind,
                "threshold": threshold,
                "literals": literals if literals is not None else [(sig, 1) for sig in inputs],
            }
        )
        return sid

    def cube(self, literals: list[tuple[int, int]]) -> int | None:
        if any(sig is None for sig, _pol in literals):
            return None
        mask = ALL
        for sig, pol in literals:
            mask &= self.signals[sig] if pol else (ALL ^ self.signals[sig])
        depth = 1 + max(self.depth[sig] for sig, _pol in literals)
        threshold = sum(1 for _sig, pol in literals if pol)
        return self._id(
            mask, depth, "cube", [sig for sig, _ in literals], len(literals),
            threshold=threshold, literals=literals,
        )

    def and_gate(self, inputs: list[int]) -> int | None:
        return self.cube([(sig, 1) for sig in inputs])

    def or_gate(self, inputs: list[int | None]) -> int | None:
        live = [sig for sig in inputs if sig is not None]
        if not live:
            return None
        if len(live) == 1:
            return live[0]
        mask = 0
        for sig in live:
            mask |= self.signals[sig]
        depth = 1 + max(self.depth[sig] for sig in live)
        return self._id(mask, depth, "or", live, len(live), threshold=1)

    def majority3(self, a: int, b: int, c: int) -> int:
        mask = (self.signals[a] & self.signals[b]) | (self.signals[a] & self.signals[c]) | (self.signals[b] & self.signals[c])
        depth = 1 + max(self.depth[a], self.depth[b], self.depth[c])
        return self._id(mask, depth, "maj3", [a, b, c], 3, threshold=2)

    def xor2(self, a: int, b: int) -> int:
        c0 = self.cube([(a, 1), (b, 0)])
        c1 = self.cube([(a, 0), (b, 1)])
        return self.or_gate([c0, c1])

    def mux(self, sel: int, a: int | None, b: int | None) -> int | None:
        if a is None and b is None:
            return None
        if a is None:
            return self.cube([(sel, 0), (b, 1)])
        if b is None:
            return self.cube([(sel, 1), (a, 1)])
        return self.or_gate([self.cube([(sel, 1), (a, 1)]), self.cube([(sel, 0), (b, 1)])])


def build_network(nb: Builder, out_bits: list[int | None]):
    net = Network(seed=0, name="rcg_alu8_depth8")
    inputs = [
        net.add_neuron(0, Role.INPUT, threshold=0.5, label=f"In{i}") for i in range(N)
    ]
    id_map = {i: inputs[i].id for i in range(N)}
    out_set = {sig for sig in out_bits if sig is not None}
    for gate_id in range(N, len(nb.signals)):
        definition = nb.gate_defs[gate_id - N]
        role = Role.OUTPUT if gate_id in out_set else Role.HIDDEN
        neuron = net.add_neuron(
            nb.depth[gate_id],
            role,
            threshold=definition["threshold"],
            label=f"G{gate_id}",
        )
        id_map[gate_id] = neuron.id
        for sig, polarity in definition["literals"]:
            delay = max(1, nb.depth[gate_id] - nb.depth[sig])
            net.connect(
                id_map[sig],
                neuron.id,
                1.0,
                delay=delay,
                sign=1 if polarity else -1,
                origin=SynapseOrigin.HANDWIRED,
            )
    return net


def main() -> None:
    start = time.perf_counter()
    nb = Builder()
    # Inputs: A0..A7 = 0..7, B0..B7 = 8..15, op0..op2 = 16..18
    A = list(range(8))
    B = list(range(8, 16))
    OP = [16, 17, 18]

    sub = nb.cube([(OP[0], 1), (OP[1], 0)])

    def g_bit(i):
        return nb.or_gate([
            nb.cube([(A[i], 1), (B[i], 1), (OP[0], 0)]),
            nb.cube([(A[i], 1), (B[i], 1), (OP[1], 1)]),
            nb.cube([(A[i], 1), (B[i], 0), (OP[0], 1), (OP[1], 0)]),
        ])

    def p_bit(i):
        return nb.or_gate([
            nb.cube([(A[i], 0), (B[i], 1), (OP[0], 0)]),
            nb.cube([(A[i], 1), (B[i], 0), (OP[0], 0)]),
            nb.cube([(A[i], 0), (B[i], 1), (OP[1], 1)]),
            nb.cube([(A[i], 1), (B[i], 0), (OP[1], 1)]),
            nb.cube([(A[i], 0), (B[i], 0), (OP[0], 1), (OP[1], 0)]),
            nb.cube([(A[i], 1), (B[i], 1), (OP[0], 1), (OP[1], 0)]),
        ])

    g = [g_bit(i) for i in range(8)]
    p = [p_bit(i) for i in range(8)]
    c = [sub]
    for i in range(8):
        terms = []
        for j in range(i + 1):
            inputs = [g[j]] + [p[k] for k in range(j + 1, i + 1)]
            terms.append(nb.and_gate(inputs) if len(inputs) > 1 else inputs[0])
        terms.append(nb.and_gate([c[0]] + p[: i + 1]))
        c.append(nb.or_gate(terms))
    addsub = [nb.xor2(p[i], c[i]) for i in range(8)]

    # bitwise ops
    and_bits = [nb.and_gate([A[i], B[i]]) for i in range(8)]
    or_bits = [nb.or_gate([A[i], B[i]]) for i in range(8)]
    xor_bits = [nb.xor2(A[i], B[i]) for i in range(8)]

    # barrel shifters (3 stages: 1,2,4)
    def shift_left(bits, amount_bits):
        cur = list(bits)
        for k, sel in enumerate(amount_bits):
            shift = 1 << k
            nxt = []
            for i in range(8):
                if i < shift:
                    nxt.append(nb.mux(sel, None, cur[i]))
                else:
                    nxt.append(nb.mux(sel, cur[i - shift], cur[i]))
            cur = nxt
        return cur

    def shift_right(bits, amount_bits):
        cur = list(bits)
        for k, sel in enumerate(amount_bits):
            shift = 1 << k
            nxt = []
            for i in range(8):
                if i + shift >= 8:
                    nxt.append(nb.mux(sel, None, cur[i]))
                else:
                    nxt.append(nb.mux(sel, cur[i + shift], cur[i]))
            cur = nxt
        return cur

    sll = shift_left(A, [B[0], B[1], B[2]])
    srl = shift_right(A, [B[0], B[1], B[2]])

    def rcg_signal(inputs, predicate, n=8):
        error_set = {x for x in range(1 << n) if predicate(x)}

        def points(mask, value):
            free = (~mask) & ((1 << n) - 1)
            sub_ = free
            while True:
                yield value | sub_
                if sub_ == 0:
                    break
                sub_ = (sub_ - 1) & free

        cubes = set()
        for x in error_set:
            mask = (1 << n) - 1
            value = x
            changed = True
            while changed:
                changed = False
                for i in range(n):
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
        cover = {cube: set(points(*cube)) & error_set for cube in kept}
        uncovered = set(error_set)
        selected = []
        while uncovered:
            best = max(
                kept,
                key=lambda c: (
                    len(cover[c] & uncovered),
                    -c[0].bit_count(),
                    -c[0],
                    -c[1],
                ),
            )
            gain = cover[best] & uncovered
            if not gain:
                break
            selected.append(best)
            uncovered -= gain
        terms = []
        for mask, value in selected:
            literals = [(inputs[i], (value >> i) & 1) for i in range(n) if (mask >> i) & 1]
            if literals:
                terms.append(nb.cube(literals))
        return nb.or_gate(terms)

    lt_low = rcg_signal(A[:4] + B[:4], lambda x: (x & 15) < ((x >> 4) & 15))
    lt_high = rcg_signal(A[4:] + B[4:], lambda x: (x & 15) < ((x >> 4) & 15))
    gt_high = rcg_signal(A[4:] + B[4:], lambda x: (x & 15) > ((x >> 4) & 15))
    lt8 = nb.or_gate([lt_high, nb.cube([(lt_low, 1), (gt_high, 0)])])
    xor_sign = nb.xor2(A[7], B[7])
    slt = nb.or_gate([
        nb.cube([(A[7], 1), (B[7], 0)]),
        nb.cube([(lt8, 1), (xor_sign, 0)]),
    ])
    slt_bits = [slt] + [None] * 7

    results = [addsub, addsub, and_bits, or_bits, xor_bits, slt_bits, sll, srl]

    # 8:1 mux
    out_bits = []
    for bit in range(8):
        terms = []
        for op in range(8):
            sig = results[op][bit]
            if sig is None:
                continue
            literals = [(OP[k], (op >> k) & 1) for k in range(3)] + [(sig, 1)]
            terms.append(nb.cube(literals))
        out_bits.append(nb.or_gate(terms))

    # expected bitsets
    exp = [bytearray((ROWS + 7) // 8) for _ in range(8)]
    for x in range(ROWS):
        r = alu(x)
        byte = x >> 3
        bit = 1 << (x & 7)
        for b in range(8):
            if (r >> b) & 1:
                exp[b][byte] |= bit
    exp_int = [int.from_bytes(bytes(e), "little") for e in exp]

    bad = sum(1 for b in range(8) if out_bits[b] is not None and nb.signals[out_bits[b]] != exp_int[b])
    bad |= sum(1 for b in range(8) if out_bits[b] is None and exp_int[b] != 0)

    op_mismatch = {}
    for op in range(8):
        mask = ALL
        for k in range(3):
            bit = (op >> k) & 1
            mask &= BIT1[16 + k] if bit else (ALL ^ BIT1[16 + k])
        count = 0
        for b in range(8):
            diff = (nb.signals[out_bits[b]] ^ exp_int[b]) if out_bits[b] is not None else exp_int[b]
            count += (diff & mask).bit_count()
        op_mismatch[op] = count
    print(
        "per-op mismatch bits: "
        + ", ".join(f"{OPS[op]}={op_mismatch[op]}" for op in range(8)),
        flush=True,
    )
    elapsed = time.perf_counter() - start

    for b in range(8):
        if out_bits[b] is None:
            print(f"  bit{b}: constant0", flush=True)
            continue
        diff = nb.signals[out_bits[b]] ^ exp_int[b]
        if diff == 0:
            print(f"  bit{b}: OK", flush=True)
            continue
        x = (diff & -diff).bit_length() - 1
        out = 0
        for k in range(8):
            if out_bits[k] is not None and (nb.signals[out_bits[k]] >> x) & 1:
                out |= 1 << k
        print(
            f"  bit{b}: first mismatch x={x} A={x & 0xFF} B={(x >> 8) & 0xFF} "
            f"op={(x >> 16) & 7} exp={alu(x)} out={out}", flush=True
        )
    for x in (0, 1, 2, 17, 255, 256, 257, 65535, 524287):
        out = 0
        for b in range(8):
            if out_bits[b] is not None and (nb.signals[out_bits[b]] >> x) & 1:
                out |= 1 << b
        a = x & 0xFF
        bb = (x >> 8) & 0xFF
        op = (x >> 16) & 7
        print(f"  x={x} A={a} B={bb} op={op} exp={alu(x)} out={out}", flush=True)

    gates = len(nb.gates)
    synapses = sum(g["fans"] for g in nb.gates)
    depth = max(nb.depth)
    fan_in = Counter(g["fans"] for g in nb.gates)
    print(
        f"block depths: addsub={nb.depth[addsub[7]]} sll={nb.depth[sll[7]]} "
        f"srl={nb.depth[srl[7]]} slt={nb.depth[slt]} mux={max(nb.depth[o] for o in out_bits if o is not None)}",
        flush=True,
    )
    print(
        f"netlist: gates={gates} synapses={synapses} depth={depth} T={depth + 1} "
        f"bad_bits={bad} time={elapsed:.2f}s",
        flush=True,
    )
    print(f"fan-in={dict(sorted(fan_in.items()))}", flush=True)
    for op, name in enumerate(OPS):
        print(f"{name}: gates share={len(results[op])} bits", flush=True)

    print("building SNN network for sample replay...", flush=True)
    net = build_network(nb, out_bits)
    print(
        f"SNN network: neurons={net.n_neurons} synapses={net.n_synapses} "
        f"layers={net.n_layers}",
        flush=True,
    )
    rng = random.Random(0)
    sample_indices = [0, 1, 2, 3, 17, 255, 256, 257, 65535, 524287]
    sample_indices += rng.sample(range(ROWS), 1024)
    sample_patterns = []
    for x in sample_indices:
        inputs = tuple((x >> i) & 1 for i in range(N))
        result = alu(x)
        targets = tuple((result >> b) & 1 for b in range(8))
        sample_patterns.append((inputs, targets))
    sample_task = Task(
        name="alu8_engine_sample",
        n_inputs=N,
        n_outputs=8,
        patterns=sample_patterns,
        ticks=10,
        readout_ticks=10,
        readout_mode=ReadoutMode.ANY_TICK,
    )
    engine_results = {}
    for ticks in (9, 10):
        ev = sample_task.evaluate(
            net, ticks=ticks, readout_ticks=ticks, mode=ReadoutMode.ANY_TICK
        )
        engine_results[ticks] = (ev.mean_bit_accuracy, ev.case_accuracy)
        print(
            f"engine sample T={ticks}: bit={ev.mean_bit_accuracy:.4f} "
            f"case={ev.case_accuracy:.4f}",
            flush=True,
        )

    out = Path("_v2_smoke/rcg_alu8_netlist_depth8")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "alu": "8-bit ADD/SUB/AND/OR/XOR/SLT/SLL/SRL, 3-bit select",
        "n_inputs": N,
        "n_outputs": 8,
        "rows": ROWS,
        "gates": gates,
        "synapses": synapses,
        "depth": depth,
        "T_min_estimate": depth + 1,
        "bad_bits": bad,
        "per_op_mismatch_bits": {OPS[op]: op_mismatch[op] for op in range(8)},
        "fan_in": dict(sorted(fan_in.items())),
        "weight_bits": 1,
        "gates_per_bit": gates / 8,
        "runtime_seconds": elapsed,
        "engine_sample_size": len(sample_indices),
        "engine_sample_bit": {str(k): v[0] for k, v in engine_results.items()},
        "engine_sample_case": {str(k): v[1] for k, v in engine_results.items()},
        "engine_neurons": net.n_neurons,
        "engine_synapses": net.n_synapses,
        "engine_layers": net.n_layers,
        "per_op": {name: "shared block" for name in OPS},
    }
    (out / "result.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"saved {out / 'result.json'}", flush=True)


if __name__ == "__main__":
    main()

