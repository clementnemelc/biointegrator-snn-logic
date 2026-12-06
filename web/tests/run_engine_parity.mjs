/**
 * Engine parity check: does the browser engine reproduce the Python core?
 *
 * Run by ``web/tests/test_engine_parity.py``, which generates the reference file
 * with the *Python* engine and then invokes this script.  The comparison is
 * deliberately exact rather than approximate: the whole point of porting the
 * engine instead of rewriting it is that a tick is a tick, and a floating-point
 * divergence would be the first sign of a real semantic mistake.
 *
 * Usage::
 *
 *     node run_engine_parity.mjs <reference.json>
 *
 * Exit code is ``0`` when every case matches, ``1`` otherwise, and the report is
 * written to stdout as JSON so the caller can render it.
 */

import { readFileSync } from 'node:fs';
import process from 'node:process';

import { Engine, PhaseOrder, DEFAULT_NEURON_PARAMS } from '../app/js/engine.js';

/**
 * Build an engine from one reference case.
 *
 * @param {object} ref reference case produced by the Python side
 * @returns {Engine}
 */
function makeEngine(ref) {
  return new Engine({
    params: {
      phase_order: ref.params?.phase_order ?? PhaseOrder.INHIB_FIRST,
      clamp_overlong_delay: Boolean(ref.params?.clamp_overlong_delay),
    },
    neurons: ref.neurons.map((neuron) => ({
      id: String(neuron.id),
      depth: neuron.depth,
      role: neuron.role ?? 'hidden',
      excitatory: neuron.excitatory !== false,
      threshold: neuron.threshold ?? DEFAULT_NEURON_PARAMS.threshold,
      params: {
        threshold: neuron.threshold ?? DEFAULT_NEURON_PARAMS.threshold,
        v_pos_leak: neuron.v_pos_leak ?? DEFAULT_NEURON_PARAMS.v_pos_leak,
        v_neg_leak: neuron.v_neg_leak ?? DEFAULT_NEURON_PARAMS.v_neg_leak,
        v_reset: neuron.v_reset ?? DEFAULT_NEURON_PARAMS.v_reset,
        refrac_abs: neuron.refrac_abs ?? DEFAULT_NEURON_PARAMS.refrac_abs,
        refrac_rel: neuron.refrac_rel ?? DEFAULT_NEURON_PARAMS.refrac_rel,
        rel_alpha: neuron.rel_alpha ?? DEFAULT_NEURON_PARAMS.rel_alpha,
        delay_line_size: neuron.delay_line_size ?? DEFAULT_NEURON_PARAMS.delay_line_size,
      },
    })),
    synapses: ref.synapses.map((synapse) => ({
      pre: String(synapse.pre),
      post: String(synapse.post),
      weight: synapse.weight,
      delay: synapse.delay,
      sign: synapse.sign,
    })),
  });
}

/**
 * Replay one case and compare against the recorded spikes.
 *
 * @param {object} ref
 * @returns {{name: string, ok: boolean, problems: string[]}}
 */
function checkCase(ref) {
  const problems = [];
  const engine = makeEngine(ref);
  const neuronIds = ref.neurons.map((neuron) => String(neuron.id));
  const stimulus = ref.inputs.map((value) => Number(value));
  const inputIds = ref.neurons.filter((neuron) => neuron.role === 'input').map((neuron) => String(neuron.id));

  if (inputIds.length !== stimulus.length) {
    problems.push(
      `case declares ${stimulus.length} input value(s) but ${inputIds.length} input-role neuron(s)`,
    );
  }

  /* ``run_trial`` injects before every tick: the stimulus on the first tick, zeros
   * afterwards (or the full per-tick stream when the task is temporal). */
  const stream = ref.stimulus_by_tick
    ? ref.stimulus_by_tick
    : [stimulus, ...Array.from({ length: ref.ticks - 1 }, () => stimulus.map(() => 0))];

  for (let index = 0; index < ref.ticks; index += 1) {
    engine.inject(stream[index] ?? stimulus.map(() => 0));
    const stats = engine.step();
    const expected = new Set((ref.spikes[index] ?? []).map((id) => String(id)));
    const actual = new Set(stats.spiked.map((id) => String(id)));
    for (const id of expected) {
      if (!actual.has(id)) problems.push(`tick ${index + 1}: neuron ${id} should have spiked`);
    }
    for (const id of actual) {
      if (!expected.has(id)) problems.push(`tick ${index + 1}: neuron ${id} spiked unexpectedly`);
    }
    for (const neuron of ref.neurons) {
      const key = String(neuron.id);
      const want = ref.potentials?.[index]?.[key];
      if (want === undefined) continue;
      const got = engine.neurons.get(key).state.v;
      if (Math.abs(got - want) > 1e-9) {
        problems.push(
          `tick ${index + 1}: neuron ${key} potential ${got} != reference ${want}`,
        );
      }
    }
    if (ref.delivered_events && ref.delivered_events[index] !== undefined) {
      if (stats.deliveredEvents !== ref.delivered_events[index]) {
        problems.push(
          `tick ${index + 1}: delivered ${stats.deliveredEvents} events, reference ${ref.delivered_events[index]}`,
        );
      }
    }
    if (problems.length > 20) break;
  }

  return {
    name: ref.name ?? 'case',
    ok: problems.length === 0,
    problems: problems.slice(0, 20),
    neuronCount: neuronIds.length,
  };
}

function main() {
  const path = process.argv[2];
  if (!path) {
    process.stderr.write('usage: node run_engine_parity.mjs <reference.json>\n');
    process.exit(2);
  }
  const payload = JSON.parse(readFileSync(path, 'utf8'));
  const cases = payload.cases ?? [];
  const results = cases.map(checkCase);
  const failures = results.filter((result) => !result.ok);
  process.stdout.write(`${JSON.stringify({ total: results.length, failures: failures.length, results }, null, 2)}\n`);
  process.exit(failures.length ? 1 : 0);
}

main();
