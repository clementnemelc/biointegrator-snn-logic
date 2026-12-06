"""Engine parity: the browser engine must reproduce the Python core tick by tick.

Why this test exists
--------------------
The viewer runs a simulation in the browser (that is what makes "flip the input
switches and press Fire" useful, exactly as in V1).  A browser engine that is
merely *similar* to the offline one is worse than no engine at all: the picture
would disagree with the CSV, and the disagreement would be invisible.

So the parity check is exact.  The Python engine drives a network, the full
per-tick record (spikes, membrane potentials, delivered event counts) is written
to a temporary file, and ``web/tests/run_engine_parity.mjs`` replays the same case
through the JavaScript engine and reports any divergence.  Floating-point
potentials are compared with a ``1e-9`` tolerance, so a real semantic difference
cannot hide behind rounding.

The check needs Node.js.  It skips - with a clear message - when ``node`` is not
on the PATH, because a research checkout must not fail its Python test suite just
because a JS runtime is missing.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import pytest

from biointegrator.baselines.handwired import build_full_adder, build_half_adder
from biointegrator.core.network import Network
from biointegrator.core.neuron import Role
from biointegrator.core.params import NeuronParams, SimParams

#: Directory holding the Node runner, relative to this test file.
WEB_TESTS_DIR = Path(__file__).resolve().parent

#: Path of the Node runner invoked by these tests.
NODE_RUNNER = WEB_TESTS_DIR / "run_engine_parity.mjs"


def _record_trial(
    network: Network,
    *,
    name: str,
    stimulus: list[int],
    ticks: int,
    stimulus_by_tick: list[list[int]] | None = None,
) -> dict[str, Any]:
    """Run one trial with the Python engine and return a comparable record.

    Parameters
    ----------
    network:
        Network to drive; it is reset first, and every neuron keeps the
        parameters it was built with (including any non-default ones), so the
        record also checks that the JS side reads per-neuron parameters.
    name:
        Case name used in the report.
    stimulus:
        Input vector for the first tick.
    ticks:
        Trial length.
    stimulus_by_tick:
        Optional explicit per-tick stimulus stream (temporal tasks).

    Returns
    -------
    dict
        JSON-serialisable case: neurons, synapses, parameters, stimulus and the
        per-tick spikes / potentials / delivered events.
    """
    network.reset_state()
    stream = stimulus_by_tick or [
        stimulus,
        *([[0] * len(stimulus)] * (ticks - 1)),
    ]

    spikes: list[list[int]] = []
    potentials: list[dict[str, float]] = []
    delivered: list[int] = []

    for tick_index in range(ticks):
        network.inject([int(value) for value in stream[tick_index]])
        stats = network.step()
        spikes.append([int(neuron_id) for neuron_id in stats.spiked])
        potentials.append(
            {str(neuron.id): float(neuron.state.v) for neuron in network.iter_neurons()}
        )
        delivered.append(int(stats.delivered_events))

    return {
        "name": name,
        "ticks": ticks,
        "inputs": [int(value) for value in stimulus],
        "stimulus_by_tick": (
            [[int(value) for value in row] for row in stimulus_by_tick]
            if stimulus_by_tick is not None
            else None
        ),
        "params": {
            "phase_order": network.params.phase_order,
            "clamp_overlong_delay": bool(network.params.clamp_overlong_delay),
        },
        "neurons": [
            {
                "id": neuron.id,
                "label": neuron.label,
                "depth": neuron.depth,
                "role": neuron.role.name.lower(),
                "excitatory": bool(neuron.excitatory),
                "threshold": float(neuron.params.threshold),
                "v_pos_leak": float(neuron.params.v_pos_leak),
                "v_neg_leak": float(neuron.params.v_neg_leak),
                "v_reset": float(neuron.params.v_reset),
                "refrac_abs": int(neuron.params.refrac_abs),
                "refrac_rel": int(neuron.params.refrac_rel),
                "rel_alpha": float(neuron.params.rel_alpha),
                "delay_line_size": int(neuron.params.delay_line_size),
            }
            for neuron in network.iter_neurons()
        ],
        "synapses": [
            {
                "pre": synapse.pre,
                "post": synapse.post,
                "weight": float(synapse.weight),
                "delay": int(synapse.delay),
                "sign": int(synapse.sign),
            }
            for synapse in network.synapses.values()
        ],
        "spikes": spikes,
        "potentials": potentials,
        "delivered_events": delivered,
    }


def _build_mixed_network() -> Network:
    """A small network that exercises every branch of the update order.

    It has an inhibitory unit, an excitatory unit, delay-1 and delay-2 synapses,
    a negative-weight (inhibitory) path that drives a potential below zero, and
    thresholds low enough that the refractory branches are reached - i.e. every
    line of ``update_wave`` is visited at least once within eight ticks.
    """
    network = Network(
        params=SimParams(ticks_per_trial=8, readout_ticks=2),
        neuron_params=NeuronParams(),
        seed=7,
        name="parity_mixed",
    )
    network.add_neurons(3, 0, Role.INPUT, label_prefix="In", threshold=0.5)
    network.add_neuron(1, Role.HIDDEN, label="Hid_Exc", excitatory=True, threshold=1.0)
    network.add_neuron(1, Role.HIDDEN, label="Hid_Inh", excitatory=False, threshold=1.0)
    network.add_neurons(1, 2, Role.HIDDEN, label_prefix="Deep", threshold=0.4)
    network.add_neurons(2, 3, Role.OUTPUT, label_prefix="Out", threshold=0.5)

    inputs = network.input_neurons()
    hidden = network.neurons_in_role(Role.HIDDEN)
    outputs = network.output_neurons()

    network.connect(inputs[0], hidden[0], 0.48, delay=1, plastic=False)
    network.connect(inputs[1], hidden[0], 0.38, delay=1, plastic=False)
    network.connect(inputs[2], hidden[0], 0.38, delay=1, plastic=False)
    network.connect(inputs[0], hidden[1], 0.71, delay=1, plastic=False)
    network.connect(inputs[1], hidden[1], 0.71, delay=1, plastic=False)
    network.connect(inputs[2], hidden[1], 0.69, delay=1, plastic=False)
    network.connect(hidden[0], hidden[2], 0.9, delay=2, plastic=False)
    network.connect(hidden[1], hidden[2], 0.6, delay=1, sign=-1, plastic=False)
    network.connect(inputs[0], outputs[0], 0.69, delay=2, plastic=False)
    network.connect(inputs[1], outputs[0], 0.62, delay=2, plastic=False)
    network.connect(inputs[2], outputs[0], 0.5, delay=2, plastic=False)
    network.connect(inputs[0], outputs[1], 0.4, delay=2, plastic=False)
    network.connect(inputs[1], outputs[1], 0.45, delay=2, plastic=False)
    network.connect(inputs[2], outputs[1], 0.42, delay=2, plastic=False)
    network.connect(hidden[0], outputs[0], 0.94, delay=1, plastic=False)
    network.connect(hidden[1], outputs[0], 1.6, delay=1, sign=-1, plastic=False)
    network.connect(hidden[2], outputs[1], 1.2, delay=1, plastic=False)
    return network


def _cases() -> list[dict[str, Any]]:
    """Every case replayed through the JavaScript engine."""
    full_adder = build_full_adder(seed=0)
    half_adder = build_half_adder(seed=0)
    mixed = _build_mixed_network()
    return [
        _record_trial(
            full_adder,
            name="handwired_full_adder_all_ones",
            stimulus=[1, 1, 1],
            ticks=8,
        ),
        _record_trial(
            half_adder,
            name="handwired_half_adder_two_inputs",
            stimulus=[1, 1],
            ticks=8,
        ),
        _record_trial(
            mixed,
            name="mixed_signs_and_delays_all_ones",
            stimulus=[1, 1, 1],
            ticks=8,
        ),
        _record_trial(
            mixed,
            name="mixed_signs_and_delays_single_input",
            stimulus=[1, 0, 0],
            ticks=8,
        ),
        _record_trial(
            mixed,
            name="mixed_signs_and_delays_temporal_stream",
            stimulus=[0, 0, 0],
            ticks=6,
            stimulus_by_tick=[
                [1, 0, 0],
                [0, 1, 0],
                [0, 0, 1],
                [1, 1, 0],
                [0, 0, 0],
                [1, 1, 1],
            ],
        ),
    ]


def _node_executable() -> str | None:
    """Path of the ``node`` binary, or ``None`` when it is unavailable."""
    return shutil.which("node")


@pytest.mark.skipif(_node_executable() is None, reason="node is not installed; browser-engine parity not checked")
def test_javascript_engine_matches_python_core(scratch: Path) -> None:
    """The JS engine must reproduce spikes, potentials and delivered events exactly."""
    reference = {"generated_by": "web/tests/test_engine_parity.py", "cases": _cases()}
    reference_path = scratch / "engine_reference.json"
    reference_path.write_text(json.dumps(reference, indent=2), encoding="utf-8")

    completed = subprocess.run(
        [_node_executable() or "node", str(NODE_RUNNER), str(reference_path)],
        capture_output=True,
        text=True,
        cwd=str(WEB_TESTS_DIR),
        check=False,
    )
    assert completed.returncode in (0, 1), (
        f"node runner failed ({completed.returncode}):\n{completed.stderr}"
    )
    report = json.loads(completed.stdout)
    assert report["total"] == len(reference["cases"]), "the runner skipped a case"
    failures = [result for result in report["results"] if not result["ok"]]
    assert not failures, "browser engine diverged from the Python core:\n" + "\n".join(
        f"{result['name']}: " + "; ".join(result["problems"]) for result in failures
    )


@pytest.mark.skipif(_node_executable() is None, reason="node is not installed")
def test_exported_models_replay_identically() -> None:
    """A sample exported for the viewer must simulate the same as its source network.

    This is the round trip that matters in practice: ``io.schema`` writes a
    document, the viewer reads it back and rebuilds an engine from it.  If the
    writer dropped a delay or a sign, the picture would lie - so the document is
    reloaded through ``io.schema`` and compared against the original network.
    """
    from biointegrator.io.schema import build_document, network_from_document

    network = build_full_adder(seed=0)
    document = build_document(network)
    restored = network_from_document(document)
    stim = [1, 1, 1]
    original = _record_trial(network, name="original", stimulus=stim, ticks=8)
    round_trip = _record_trial(restored, name="round_trip", stimulus=stim, ticks=8)
    assert original["spikes"] == round_trip["spikes"]
    assert original["potentials"] == round_trip["potentials"]
