// Every spec runs with the run tool table registered, as every process does from
// `wireSharedPorts` (model-step-tools 1.1), and the record parts `cr_record` reads (5.1): the
// production paths a spec drives (`runContractActivity`, `finalizeContractOutput`, the intake runs)
// read them through `runToolsPorts()` and `readCrPart`. Registered before each test, so a spec that
// resets them for a case of its own leaves the next case as production is. An engine a spec builds
// by hand is handed the table explicitly (`specRunTools()`).
//
// Imported when the first test runs, never when this file loads: a spec's `vi.mock` of a module
// the table reaches applies only to a module loaded after it is registered.

import { beforeEach } from 'vitest';

beforeEach(async () => {
  const { registerCrRunTools } = await import(
    '../../src/change-requests/core/run-tools/registry.js'
  );
  const { runToolTable } = await import('../../src/infrastructure/run-tools.js');
  const { registerBuiltInCrParts } = await import(
    '../../src/change-requests/core/deliverables/cr-part-readers.js'
  );
  const { registerFeatureExperiments } = await import(
    '../../src/change-requests/core/ports/FeatureExperiments.port.js'
  );
  const { IntakeExperiments } = await import(
    '../../src/change-requests/core/scope/feature-experiments.js'
  );
  const { registerRunTemps } = await import('../../src/shared/core/ports/RunTemps.port.js');
  const { openRunTemp } = await import('../../src/shared/infrastructure/process/run-temp.js');
  registerRunTemps(openRunTemp);
  registerCrRunTools(runToolTable());
  registerFeatureExperiments(new IntakeExperiments());
  registerBuiltInCrParts();
});
