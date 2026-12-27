import type { Experiment } from '@rogo/api-schemas';

import { getLogger } from '../../../logger.js';
import type { DocumentSink } from '../ports/DocumentSink.port.js';
import {
  findExperimentCheckouts,
  getExperimentCheckouts,
  intakeExperimentsOwner,
} from '../ports/ExperimentCheckouts.port.js';
import type { FeatureExperiments, FeatureRepository } from '../ports/FeatureExperiments.port.js';
import type { CrRunFacts } from '../run-tools/run-facts.js';
import { closeRunChecks, openRunChecks } from '../verification/check-runs.js';
import { ExperimentLog, experimentsOf } from '../verification/experiment-log.js';
import { featureRunReadsOf, featureScreensOf } from './feature-run-reads.js';

/** An intake's experiments: one workspace per repository it reads, kept while the intake is open. */
export class IntakeExperiments implements FeatureExperiments {
  async open(
    runId: string,
    sink: DocumentSink,
    repositories: readonly FeatureRepository[],
  ): Promise<Partial<CrRunFacts>> {
    openRunChecks(runId);
    const facts = featureRunReadsOf({
      runId,
      owner: intakeExperimentsOwner(runId),
      repositories,
      log: new ExperimentLog({
        earlier: experimentsOf(await sink.readDraft()),
        save: (patch) => sink.mergeDraft(patch),
      }),
    });
    const screens = await featureScreensOf(repositories, facts.checks);
    return { ...facts, ...(screens !== null && { screens }) };
  }

  async folderOf(runId: string): Promise<string> {
    return await getExperimentCheckouts().folderOf(intakeExperimentsOwner(runId));
  }

  triedIn(draft: Record<string, unknown> | null): readonly Experiment[] {
    return experimentsOf(draft);
  }

  stop(runId: string): void {
    closeRunChecks(runId);
  }

  async remove(runId: string): Promise<void> {
    closeRunChecks(runId);
    await findExperimentCheckouts()?.remove(intakeExperimentsOwner(runId));
  }

  async sweep(openIds: readonly string[]): Promise<number> {
    const checkouts = findExperimentCheckouts();
    if (checkouts === undefined) return 0;
    const kept = new Set(openIds.map((id) => intakeExperimentsOwner(id)));
    const owners = await checkouts.owners();
    const left = owners.filter(
      (owner) => owner.startsWith(intakeExperimentsOwner('')) && !kept.has(owner),
    );
    for (const owner of left) await checkouts.remove(owner);
    if (left.length > 0) getLogger().info({ owners: left }, 'cr_intake.experiments.swept');
    return left.length;
  }
}
