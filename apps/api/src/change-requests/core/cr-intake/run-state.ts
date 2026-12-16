// What the intake page and the tools say of an intake's run
// (_plans/intake-reruns-and-ask-about-intake.md, 2.1–2.2): whether one is live, and how the last
// one ended. Liveness is the run's — the headless workflow (`IntakeRunState`), the hosted session
// (`SessionHost`); the outcome is the intake row's, since a failed analyst run ends its workflow
// normally.

import type { IntakeRunView } from '@rogo/api-schemas';
import { featureSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import { getSessionHost } from '../../../agent-execution/core/ports/SessionHost.port.js';

import { getIntakeRunState, type IntakeRunLiveness } from './ports/IntakeRunState.port.js';
import { CR_INTAKE_FEATURE } from './run.js';
import { type Intake, isOpenIntakeStatus } from './types.js';

// Live: something is working on it now. An unresponsive run is open but not working.
export function isLive(state: IntakeRunLiveness): boolean {
  return state === 'queued' || state === 'running';
}

export function lastOutcomeOf(
  intake: Pick<Intake, 'status' | 'submittedVersion' | 'failureReason'>,
): Pick<IntakeRunView, 'lastOutcome' | 'lastFailure'> {
  if (intake.status === 'failed') {
    return { lastOutcome: 'failed', lastFailure: intake.failureReason };
  }
  return {
    lastOutcome: intake.submittedVersion === null ? 'none' : 'submitted',
    lastFailure: null,
  };
}

export async function livenessOf(
  intake: Pick<Intake, 'id' | 'mode' | 'status'>,
): Promise<IntakeRunLiveness> {
  if (intake.mode === 'auto_session') {
    return getSessionHost().isOpen(featureSessionKey(CR_INTAKE_FEATURE, intake.id))
      ? 'running'
      : 'closed';
  }
  // An intake that is over runs nothing the page waits on; Temporal is not asked.
  if (!isOpenIntakeStatus(intake.status)) return 'closed';
  return getIntakeRunState().liveness(intake.id);
}

export async function intakeRunOf(intake: Intake): Promise<IntakeRunView> {
  const state = await livenessOf(intake);
  return { live: isLive(state), state, ...lastOutcomeOf(intake) };
}
