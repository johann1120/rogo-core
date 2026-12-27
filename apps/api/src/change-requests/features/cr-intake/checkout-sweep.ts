// The checkout sweep (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "Its ports" → `IntakeCheckouts.sweep`): a session's checkouts go
// when it parks or closes, and anything an intake left behind — a crash
// between a park and its release, an intake closed from another process —
// goes here, once at boot and daily. An open intake's checkouts are kept: it
// may be running.

import { getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import { getIntakeCheckouts } from '../../core/cr-intake/ports/IntakeCheckouts.port.js';
import { getIntakeStore } from '../../core/cr-intake/ports/IntakeStore.port.js';
import { getFeatureExperiments } from '../../core/ports/FeatureExperiments.port.js';

const DAY_MS = 24 * 60 * 60 * 1000;

async function sweepOnce(): Promise<void> {
  try {
    const open = await getIntakeStore().openIds();
    const released = await getIntakeCheckouts().sweep(open);
    await getFeatureExperiments().sweep(open);
    if (released.length > 0) getLogger().info({ released }, 'cr_intake.checkouts.swept');
  } catch (error) {
    noteSweepFailure();
    getLogger().warn({ error }, 'cr_intake.checkouts.sweep_failed');
  }
}

// Returns the stop, for the shutdown handlers.
export function startIntakeCheckoutSweep(intervalMs = DAY_MS): () => void {
  const sweep = startSweep({
    name: 'cr_intake_checkouts',
    intervalMs,
    initial: true,
    overlap: 'allow',
    shutdown: 'drain',
    work: sweepOnce,
  });
  return () => {
    sweep.stop();
  };
}
