import type { Experiment } from '@rogo/api-schemas';

import { getFeatureExperiments } from '../ports/FeatureExperiments.port.js';
import { getIntakeStore } from './ports/IntakeStore.port.js';

import { IntakeDraftState } from './tools.js';

export async function intakeProgress(intakeId: string) {
  const draft = await getIntakeStore().readEngineDraft(intakeId);
  const state = new IntakeDraftState();
  state.hydrate(draft);
  return { tried: getFeatureExperiments().triedIn(draft), refusedSubmits: state.refusedSubmits() };
}

export async function intakeTrials(intakeId: string): Promise<readonly Experiment[]> {
  const { tried } = await intakeProgress(intakeId);
  return tried;
}
