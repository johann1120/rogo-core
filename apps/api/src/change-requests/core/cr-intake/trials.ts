import type { Experiment } from '@rogo/api-schemas';

import { getFeatureExperiments } from '../ports/FeatureExperiments.port.js';
import { getIntakeStore } from './ports/IntakeStore.port.js';

export async function intakeTrials(intakeId: string): Promise<readonly Experiment[]> {
  return getFeatureExperiments().triedIn(await getIntakeStore().readEngineDraft(intakeId));
}
