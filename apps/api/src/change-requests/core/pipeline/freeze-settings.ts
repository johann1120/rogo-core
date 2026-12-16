// A change request's settings, taken when it starts (_plans/settings-registry/settings-registry.md,
// 1.3 and 3.1): every change-request policy setting's value at its repository, from one coherent
// read, kept on its row and handed to the workflow in its input. Both start paths take them —
// `startChangeRequest` and the dev seeds' start — beside the definition they freeze.
//
// Written once. A start retried after its values were kept (the claim given back because the
// workflow was never asked for) keeps the first values: the record is refused `already_recorded`
// and the values are read back, so the row and the input always agree. Redo and resume start no
// workflow and take nothing: they run on what is kept.

import type { FrozenSettings } from '../../../platform/core/domain/settings/frozen.js';
import {
  FrozenSettingsRefusedError,
  getFrozenSettings,
} from '../../../platform/core/ports/FrozenSettings.port.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';

export async function freezeSettings(
  changeRequestId: string,
  repositoryId: string,
): Promise<FrozenSettings> {
  const frozen = getFrozenSettings();
  const values = await getSettings().snapshot({ level: 'repository', id: repositoryId });
  try {
    await frozen.record(changeRequestId, values);
    return values;
  } catch (error) {
    if (!(error instanceof FrozenSettingsRefusedError) || error.reason !== 'already_recorded') {
      throw error;
    }
    const kept = await frozen.read(changeRequestId);
    if (kept === null) throw error;
    return kept;
  }
}
