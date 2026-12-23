// What the central requirement-spec check reads (design-levels-adoption 7.2,
// `structured-contract/checks/requirement-specs.ts`), read once before a run by the two gates that
// run it — the developer's and, for a legacy record, its code review's — so the check itself stays
// pure:
//
//   - the requirement → spec links: the verification source of the nearest ancestor level of the
//     delivery being judged that declares one and ran (plan-review-on-the-shared-doer-reviewer-base
//     5.1, the doer ability `verificationOf`, `review-protocol/adapter.ts`) — the detailed design's
//     `verification` — else the fallback one that ran, the plan steps' `verifies`. The ancestors are
//     its level's declared `parent` chain, each `parentWhenSkipped` included; which of them declares
//     a source is read off its doer's registered contract — never an activity name. The delivery
//     names its source by that ancestor's level;
//   - whether the run's phase is the plan's last;
//   - what the verification manifests carry: every phase's plan steps' `verifiedBy.specs` and every
//     delivery of the level's doer's accepted `deferredSpecs` — the specs the required verification
//     script runs and the runner proves ran (`infrastructure/agents/system/verify.ts`,
//     `readSpecManifest`). A repository that requires no verification script runs no manifest at
//     all: the set is empty.
//
// An ancestor's delivery is read by the id the run was told (`upstream`, 3.2; none in it: it did not
// run), else from the outputs the run was handed (`handed`), else by recency. Every read fails to
// "cannot be told", logged, never to a refusal: "we failed to look" is not evidence the work lacks a
// spec. An upstream read that fails — a source's record, the plan file — is named in `unread`,
// which the check records `not_checked` (4.2): never silence a reviewer reads as clear. A failed
// source read stops the walk — which source holds cannot be told. The manifests' read is the
// check's own `manifest_unread`.

import { DEVELOPER_DELIVERY } from '@rogo/api-schemas';

import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import {
  type TestDeclarations,
  testDeclarationsOf,
} from '../../../shared/core/domain/citation/test-titles.js';
import { hasTitleReader } from '../../../shared/core/domain/test-files.js';
import type { DeveloperDelivery } from '../doer-reviewer/contract.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import { upstreamProducersOf } from '../doer-reviewer/gate-rows.js';
import type { LevelDefinition } from '../doer-reviewer/level.js';
import {
  exactPhaseOutputs,
  referencedDeliveryOf,
  type UpstreamReads,
} from '../domain/prior-output.js';
import { readRequiredVerificationScripts } from '../domain/verification-settings.js';
import { LEVEL_REGISTRY } from '../levels/registry.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import { getPlanFileStore } from '../ports/PlanFileStore.port.js';
import { getPriorOutputReader, type PhaseOutput } from '../ports/PriorOutputReader.port.js';
import type { VerifyingDoer } from '../review-protocol/adapter.js';
import { verifyingDoerOf } from '../review-protocol/adapter.js';
import type { RequirementSpecsDelivery } from '../structured-contract/checks/requirement-specs.js';
import { listStructuredContracts } from '../structured-contract/registry.js';
import { readWorktreeFiles } from '../structured-contract/worktree-read.js';
import { acceptedPlanOf, type PlanPhases, referencedManifestSpecs } from './accepted-plan.js';
import { plannedManifestSpecs, specPath } from './requirement-spec-links.js';

export interface RequirementSpecFacts {
  // The links to hold the work to; null when no source names a requirement's spec.
  readonly delivery: RequirementSpecsDelivery | null;
  // Whether the run's phase is the plan's last; null when it cannot be told.
  readonly lastPhase: boolean | null;
  // The spec files a verification manifest carries; null when it could not be read.
  readonly manifest: ReadonlySet<string> | null;
  // The plan file as read (null: absent or unreadable), for a caller that reads more of it.
  readonly plan: PlanPhases | null;
  // The upstream reads that failed, each by what it is (an activity type, `PLAN_FILE`); absent or
  // [] when every read was made.
  readonly unread?: readonly string[];
}

/**
 * What each spec file a link names cases for declares, read from the work as delivered — the one
 * read `code.requirement-specs` needs to look a named test up, so the check stays pure. A file
 * with no title reader, or one that could not be read, answers null: its cases are not checked.
 */
export async function namedSpecDeclarations(
  worktreePath: string,
  delivery: RequirementSpecsDelivery | null,
): Promise<(relPath: string) => TestDeclarations | null> {
  const specs = [
    ...new Set(
      (delivery?.links ?? [])
        .filter((link) => (link.cases ?? []).length > 0)
        .flatMap((link) => link.specs),
    ),
  ].filter((spec) => hasTitleReader(spec));
  const declared = new Map<string, TestDeclarations>();
  for (const read of await readWorktreeFiles(worktreePath, specs)) {
    if (read.content !== null) declared.set(read.path, testDeclarationsOf(read.content));
  }
  return (relPath) => declared.get(specPath(relPath)) ?? null;
}

/** What `unread` names a failed read of the plan file by. */
export const PLAN_FILE = 'plan';

export interface RequirementSpecFactsInput {
  // The level whose delivery the check judges (the developer's): its ancestors are the sources.
  readonly levelId: string;
  readonly changeRequestId: string;
  readonly worktreePath: string;
  readonly crDocsDir: string;
  readonly planPhaseId: string | null;
  // Spec files the delivery being judged defers, beyond those already on record.
  readonly deferredNow?: readonly string[];
  // The run's upstream read by id (plan-review-on-the-shared-doer-reviewer-base 3.2): each source
  // is the accepted delivery it names, never the newest; one it does not name did not run. Absent:
  // a run told none — read from `handed`, else by recency.
  readonly upstream?: UpstreamReads;
  // The outputs the run was handed, by activity type (a code review's prior outputs): a source in
  // them is read from them. Absent: none handed.
  readonly handed?: Readonly<Record<string, Record<string, unknown>>>;
}

const NOTHING: RequirementSpecFacts = {
  delivery: null,
  lastPhase: null,
  manifest: null,
  plan: null,
  unread: [],
};

/** The facts, or "nothing can be told" when there is no plan phase to place the run in. */
export async function requirementSpecFactsFor(
  input: RequirementSpecFactsInput,
): Promise<RequirementSpecFacts> {
  const aggregate = input.upstream?.aggregate ?? input.upstream?.acceptedPhases;
  const finalFix = input.planPhaseId === null && aggregate !== undefined;
  if (input.planPhaseId === null && !finalFix) return NOTHING;
  const unread: string[] = [];
  const plan = await planOf(input, unread);
  const source = await verificationSourceFor(input, unread);
  if (source === 'unread') {
    // No source can be told: only where the run stands, so the check knows whether it matters.
    return {
      ...NOTHING,
      lastPhase: finalFix ? true : lastPhaseOf(plan, input.planPhaseId),
      plan,
      unread,
    };
  }
  if (source === null) {
    return unread.length === 0
      ? { ...NOTHING, plan }
      : {
          ...NOTHING,
          lastPhase: finalFix ? true : lastPhaseOf(plan, input.planPhaseId),
          plan,
          unread,
        };
  }
  const lastPhase = finalFix ? true : lastPhaseOf(plan, input.planPhaseId);
  // The manifests matter only where the work is held to the specs.
  const manifest = lastPhase === true ? await manifestOf(input, plan) : null;
  return { delivery: source, lastPhase, manifest, plan, unread };
}

/** An ancestor level that declares a verification source, with that ability. */
export interface VerificationSourceLevel {
  readonly level: LevelDefinition;
  readonly verifying: VerifyingDoer;
}

/**
 * The ancestor levels of `levelId` that declare a verification source, nearest first (its declared
 * `parent` chain, each `parentWhenSkipped` included): each read off its doer's registered contract.
 */
export function verificationSourcesOf(levelId: string): VerificationSourceLevel[] {
  const level = LEVEL_REGISTRY.level(levelId);
  return upstreamProducersOf(level, LEVEL_REGISTRY.levels)
    .toReversed()
    .flatMap((doer) => {
      const ancestor = LEVEL_REGISTRY.levelOfDoer(doer);
      const verifying = verifyingDoerOf(doerAdapterOf(doer));
      return ancestor === undefined || verifying === null ? [] : [{ level: ancestor, verifying }];
    });
}

export interface StepVerificationSource {
  readonly activityType: string;
  readonly verifying: VerifyingDoer;
}

export function stepVerificationSources(): StepVerificationSource[] {
  return listStructuredContracts().flatMap((contract) =>
    contract.verification === undefined
      ? []
      : [{ activityType: contract.activityType, verifying: contract.verification }],
  );
}

export function verificationNamesOf(levelId: string, source: string): string | undefined {
  return (
    stepVerificationSources().find((entry) => entry.activityType === source)?.verifying
      .verificationNames ?? verificationSourceLevelOf(levelId, source)?.verifying.verificationNames
  );
}

export function stepVerificationDeliveryOf(
  step: StepVerificationSource,
  output: Record<string, unknown>,
): RequirementSpecsDelivery | null {
  const read = readDoerDelivery(output);
  const links = step.verifying.verificationOf(read.payload, read.forWorkflow.toldParameters);
  return links.length === 0 ? null : { source: step.activityType, links: [...links] };
}

function toldStepSource(
  input: RequirementSpecFactsInput,
): { step: StepVerificationSource; output: Record<string, unknown> | null } | null {
  for (const step of stepVerificationSources()) {
    if (input.upstream?.stepSources?.has(step.activityType) !== true) continue;
    return { step, output: input.upstream.deliveries.get(step.activityType)?.output ?? null };
  }
  return null;
}

// The source a finding saved before 5.1 named the plan steps by — the fallback source, today the
// planner's level.
const LEGACY_FALLBACK_SOURCE = 'plan';

/**
 * The declaring level a saved source names (a finding's or a delivery's `source`), among the
 * ancestors of `levelId`: the level of that id, or — for a finding saved before 5.1 — `plan`, the
 * fallback source's. Undefined: no declaring ancestor of that name.
 */
export function verificationSourceLevelOf(
  levelId: string,
  source: string,
): VerificationSourceLevel | undefined {
  const sources = verificationSourcesOf(levelId);
  return (
    sources.find((entry) => entry.level.id === source) ??
    (source === LEGACY_FALLBACK_SOURCE
      ? sources.find((entry) => entry.verifying.verificationFallback === true)
      : undefined)
  );
}

// The verification source the delivery is held to: the nearest declaring ancestor that ran, each
// one that is no fallback first; else the nearest fallback that ran. `'unread'`: a source's record
// could not be read, so which one holds cannot be told (named in `unread`). Null: none ran, or the
// one that holds names no link.
async function verificationSourceFor(
  input: RequirementSpecFactsInput,
  unread: string[],
): Promise<RequirementSpecsDelivery | null | 'unread'> {
  const told = toldStepSource(input);
  if (told !== null && told.output !== null)
    return stepVerificationDeliveryOf(told.step, told.output);
  const sources = verificationSourcesOf(input.levelId);
  const ordered = [
    ...sources.filter((entry) => entry.verifying.verificationFallback !== true),
    ...sources.filter((entry) => entry.verifying.verificationFallback === true),
  ];
  for (const { level, verifying } of ordered) {
    let output: Record<string, unknown> | null;
    try {
      output = await deliveryOf(input, level.doer);
    } catch (error) {
      getLogger().warn(
        { changeRequestId: input.changeRequestId, activityType: level.doer, err: error },
        'requirement_specs.source_unread',
      );
      unread.push(level.doer);
      return 'unread';
    }
    if (output === null) continue;
    if (told !== null && verifying.verificationFallback !== true) {
      getLogger().warn(
        { changeRequestId: input.changeRequestId, activityType: told.step.activityType },
        'requirement_specs.step_source_skipped',
      );
      unread.push(told.step.activityType);
      return 'unread';
    }
    return verificationDeliveryOf({ level, verifying }, output);
  }
  return null;
}

/**
 * What a declaring level's record holds the work to: the links its delivery names (its payload and
 * the parameters it was told, as stored in either layout), its source named by its level; null when
 * it names none.
 */
export function verificationDeliveryOf(
  { level, verifying }: VerificationSourceLevel,
  output: Record<string, unknown>,
): RequirementSpecsDelivery | null {
  const read = readDoerDelivery(output, { side: 'doer' });
  const links = verifying.verificationOf(read.payload, read.forWorkflow.toldParameters);
  if (links.length === 0) return null;
  return {
    source: level.id,
    ...(verifying.verificationFallback === true && { flagsUnnamed: true }),
    links: [...links],
  };
}

// One ancestor's accepted delivery, by its doer's activity type: by id where the run was told its
// upstream, else from what the run was handed, else the newest. Null: it did not run.
async function deliveryOf(
  input: RequirementSpecFactsInput,
  doer: string,
): Promise<Record<string, unknown> | null> {
  if (input.upstream !== undefined) {
    const level = LEVEL_REGISTRY.levelOfDoer(doer);
    if (level === undefined) return null;
    return (
      referencedDeliveryOf(input.upstream, { level: level.id, doer }, consumerOf(input))?.output ??
      null
    );
  }
  return legacyDeliveryOf(input, doer);
}

// Definitions predating exact upstream dispatch may use their handed output or historical reader.
async function legacyDeliveryOf(input: RequirementSpecFactsInput, doer: string) {
  const handed = input.handed === undefined ? undefined : new Map(Object.entries(input.handed));
  if (handed?.has(doer) === true) return handed.get(doer) ?? null;
  return await getPriorOutputReader().latestOutput(input.changeRequestId, doer);
}

// A doer's adapter, off its registered contract (a doer-side review protocol); undefined when none
// is registered for it.
function doerAdapterOf(activityType: string) {
  const contract = listStructuredContracts().find(
    (entry) =>
      (entry.activityType === activityType || (entry.alsoServes ?? []).includes(activityType)) &&
      entry.reviewProtocol?.side === 'doer',
  );
  const adapter = contract?.reviewProtocol;
  return adapter?.side === 'doer' ? adapter : undefined;
}

/** Whether `planPhaseId` is the plan's last phase; null when the plan does not have it. */
export function lastPhaseOf(plan: PlanPhases | null, planPhaseId: string | null): boolean | null {
  if (planPhaseId === null) return null;
  const phases = plan?.phases ?? [];
  if (!phases.some((phase) => phase.id === planPhaseId)) return null;
  return phases.at(-1)?.id === planPhaseId;
}

// The plan file; null when it is absent, or when it cannot be read — then named in `unread`.
async function planOf(
  input: RequirementSpecFactsInput,
  unread: string[],
): Promise<PlanPhases | null> {
  try {
    if (input.upstream !== undefined) return acceptedPlanOf(input.upstream, consumerOf(input)).plan;
    return await getPlanFileStore().read(
      input.worktreePath,
      input.crDocsDir,
      input.changeRequestId,
    );
  } catch (error) {
    getLogger().warn(
      { changeRequestId: input.changeRequestId, err: error },
      'requirement_specs.plan_unread',
    );
    unread.push(PLAN_FILE);
    return null;
  }
}

async function manifestOf(
  input: RequirementSpecFactsInput,
  plan: PlanPhases | null,
): Promise<ReadonlySet<string> | null> {
  try {
    if (!(await requiresVerificationScript(input.changeRequestId))) return new Set();
    const aggregate = input.upstream?.aggregate ?? input.upstream?.acceptedPhases;
    let outputs: PhaseOutput[];
    if (aggregate === undefined) outputs = await legacyManifestOutputs(input);
    else {
      const phases =
        aggregate.phases.length === 0
          ? []
          : await getPhaseService().findByCrId(input.changeRequestId);
      outputs = exactPhaseOutputs(
        aggregate,
        phases.map((phase) => ({ phaseId: phase.id, phaseNumber: phase.phaseNumber })),
      );
    }
    // Each phase's accepted list, the developer pair's extension part (`DeveloperDelivery`).
    const deferred = outputs.flatMap((entry) => {
      const delivery: Pick<DeveloperDelivery, 'deferredSpecs'> = readDoerDelivery(entry.output, {
        extension: DEVELOPER_DELIVERY,
        side: 'doer',
      });
      return stringsOf(delivery.deferredSpecs);
    });
    const current = input.upstream?.deliveries.get(LEVEL_REGISTRY.level(input.levelId).doer);
    const fix = aggregate?.fix;
    const additional = [current, fix].flatMap((entry) =>
      entry === undefined || entry === null
        ? []
        : stringsOf(
            readDoerDelivery(entry.output, { extension: DEVELOPER_DELIVERY }).deferredSpecs,
          ),
    );
    const planned =
      aggregate === undefined || input.upstream === undefined
        ? plannedManifestSpecs(plan)
        : referencedManifestSpecs(input.upstream, plan, outputs);
    return new Set(
      [...planned, ...deferred, ...additional, ...(input.deferredNow ?? [])].map((spec) =>
        specPath(spec),
      ),
    );
  } catch (error) {
    getLogger().warn(
      { changeRequestId: input.changeRequestId, err: error },
      'requirement_specs.manifest_unread',
    );
    return null;
  }
}

function consumerOf(input: RequirementSpecFactsInput) {
  return (
    input.upstream?.deliveries.get(LEVEL_REGISTRY.level(input.levelId).doer) ??
    input.upstream?.aggregate?.fix ??
    undefined
  );
}

// Older work-level dispatches have no acceptedPhases companion. Retain their explicit legacy
// lookup only; the modern path passes a present companion, even when it names no deliveries.
async function legacyManifestOutputs(input: RequirementSpecFactsInput) {
  return await getPriorOutputReader().latestOutputsPerPhase(
    input.changeRequestId,
    LEVEL_REGISTRY.level(input.levelId).doer,
  );
}

// Whether the repository's settings require a verification script — the only run that is handed a
// manifest. Throws when it cannot be read: the caller reads that as "cannot be told".
async function requiresVerificationScript(changeRequestId: string): Promise<boolean> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw new Error(`change request ${changeRequestId} not found`);
  const repo = await getRepositoryService().findById(cr.repositoryId);
  if (repo === null) throw new Error(`repository ${cr.repositoryId} not found`);
  return readRequiredVerificationScripts(repo.settings).scripts.length > 0;
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}
