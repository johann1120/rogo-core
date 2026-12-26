import {
  functionalAreaListRevisionSchema,
  RELEASE_PLAN_DELIVERY,
  readDoerDelivery,
  readReviewerVerdict,
  SOLUTION_DESIGN_DELIVERY,
  submitReleasePlanSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import {
  planPhaseAt,
  renderPhasePlan,
} from '../../../change-requests/core/activities/phase-planner/render.js';
import {
  renderReleasePlanDocs,
  submissionToPlanFile,
} from '../../../change-requests/core/activities/release-plan/renderers.js';
import {
  activityStepId,
  crPhasePlanRel,
  crPlanFileRel,
  PHASE_PLAN_MD,
  PLAN_FILE_YAML,
  phaseStepId,
} from '../../../change-requests/core/deliverables/layout.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { Attempt } from '../domain/replay-attempt.js';
import { inventory, type Source, unique } from './manifest.js';
import { historicalContext, reconcile } from './preparation.js';

type Context = ReturnType<typeof historicalContext>;
export const recoveredDocument = z.strictObject({
  file: z.string().refine((file) => {
    const relative = /^_rogo\/change-requests\/CR-[1-9]\d*-[a-z0-9_-]+\/(.+)$/i.exec(file)?.at(1);
    return (
      relative !== undefined &&
      (relative === PLAN_FILE_YAML ||
        relative === PHASE_PLAN_MD ||
        /^design\/[a-z0-9_-]+\.md$/i.test(relative))
    );
  }),
  content: z.string(),
  record: z.uuid(),
  provenance: z.enum(['retained sections', 'rendered plan', 'rendered phase']),
});
type Document = z.infer<typeof recoveredDocument>;

function plannerDocuments(
  row: Attempt,
  number: number,
  phaseNumber: number | null | undefined,
): Document[] {
  const delivery = readDoerDelivery(row.output, { extension: RELEASE_PLAN_DELIVERY });
  const planPath = delivery.delivered.documents.find((file) => file.endsWith(`/${PLAN_FILE_YAML}`));
  const slug = planPath?.match(/^_rogo\/change-requests\/CR-\d+-([a-z0-9_-]+)\//i)?.at(1);
  const payload = submitReleasePlanSchema.safeParse(delivery.read.payloads.stored).data;
  if (!payload || !slug || !planPath || planPath !== crPlanFileRel(number, slug)) return [];
  const render = { crNumber: number, crSlug: slug, crTitle: '', payload };
  const plan = renderReleasePlanDocs(render).find((d) => d.relativePath === planPath);
  if (!plan) return [];
  const docs: Document[] = [
    { file: planPath, content: plan.content, provenance: 'rendered plan', record: row.id },
  ];
  if (!phaseNumber) return docs;
  const file = submissionToPlanFile(render);
  const phase = planPhaseAt(file, phaseNumber);
  const specification = delivery.phases?.at(phaseNumber - 1);
  if (phase && specification)
    docs.push({
      file: crPhasePlanRel(number, slug),
      provenance: 'rendered phase',
      record: row.id,
      content: renderPhasePlan({
        cr: file.cr,
        phase,
        phaseNumber,
        totalPhases: file.phases.length,
        delivers: specification.description,
        planPath,
      }),
    });
  return docs;
}

function recoveredDocuments(row: Attempt, number: number, context: Context): Document[] {
  const delivery = readDoerDelivery(row.output, { extension: SOLUTION_DESIGN_DELIVERY });
  if (delivery.delivered.documents.some((file) => file.endsWith(`/${PLAN_FILE_YAML}`)))
    return plannerDocuments(row, number, context.placement?.at(-1)?.phaseNumber);
  const docs: Document[] = [];
  for (const [name, content] of Object.entries(delivery.delivered.renderedDocuments ?? {})) {
    const matches = delivery.delivered.documents.filter(
      (file) =>
        file.startsWith(`_rogo/change-requests/CR-${String(number)}-`) &&
        file.endsWith(`/design/${name}`),
    );
    if (matches.length === 1)
      docs.push(
        recoveredDocument.parse({
          file: matches[0],
          record: row.id,
          content,
          provenance: 'retained sections',
        }),
      );
  }
  return docs;
}

function recordedStep(level: NonNullable<Context['placement']>[number] | undefined, a: Attempt) {
  const scopedStep = level?.phaseNumber
    ? phaseStepId(level.phaseNumber, level.stepKey)
    : level?.stepKey;
  return scopedStep && activityStepId(scopedStep, a.step) === a.trigger?.['stepId']
    ? level?.stepKey
    : undefined;
}
function callOf(
  source: Source,
  a: Attempt,
  context: Context,
  feedback: string | null,
  gaps: Set<string>,
) {
  const scheduled = source.sealed?.find((e) => e.id === a.id && e.attempt === a.attempt)?.scheduled;
  if (scheduled && reconcile(source, a).length === 0)
    return { input: scheduled, origin: 'workflow history' };
  const level = context.placement?.at(-1);
  const retained = new Set([
    'phaseId',
    'upstream',
    'stepSources',
    'reviewed',
    'completionGeneration',
    'completionPolicy',
    'completionInput',
    'phaseDeliveries',
    'aggregateLevel',
    'failedList',
    'budgetContinuationOwner',
    'answerTo',
    'designCorrection',
    'reviewedDeliveries',
    'parameters',
  ]);
  const fields = Object.entries(a.input ?? {}).filter(([k]) => retained.has(k));
  if (a.input?.['panel']) gaps.add('scheduled panel seat');
  if (a.input?.['reviewed']) gaps.add('scheduled independence demand');
  gaps.add('workflow correlation and dispatch-only fields');
  const stepId = recordedStep(level, a);
  if (!stepId) gaps.add('workflow step id');
  const empty = a.trigger?.['priorCommentCount'] === 0 ? [] : undefined;
  const comments = feedback ? [feedback] : empty;
  if (!comments || feedback) gaps.add('scheduled prior comment text and framing');
  return {
    origin: 'recorded input and workflow placement',
    input: {
      ...Object.fromEntries(fields),
      changeRequestId: source.cr,
      recordId: a.id,
      activityType: a.step,
      attempt: a.attempt,
      ...(stepId && { stepId }),
      ...(a.runNumber && { run: a.runNumber }),
      ...(typeof a.trigger?.['cycle'] === 'number' && { cycle: a.trigger['cycle'] }),
      ...(context.placement && { placement: context.placement }),
      ...(comments && { priorComments: comments }),
    },
  };
}

export function historicalImage(source: Source, a: Attempt, missing: readonly string[]) {
  if (
    source.start ||
    a.input?.['changeRequestId'] !== source.cr ||
    a.input['activityType'] !== a.step ||
    (a.input['phaseId'] ?? null) !== a.phase
  )
    throw new Error('Missing or conflicting historical activity input');
  const context = historicalContext(source, a);
  const gaps = new Set([
    ...missing,
    ...context.gaps,
    'pre-attempt CR document and version',
    'session start and continuation evidence',
    'workspace index, unstaged and untracked state',
    'original CR document revisions and requirements',
    'toolchain, dependency cache and harness version',
  ]);
  const ids = new Set(context.records.map((r) => r.record));
  const upstream = new Set(
    context.records.filter((r) => r.part === 'upstream').map((r) => r.record),
  );
  if (context.revision) ids.add(context.revision.producer);
  const prior = Array.from(ids, (id) =>
    unique(
      source.attempts.filter((p) => p.id === id),
      'prior activity',
    ),
  );
  const records = prior.map((p) => ({
    id: p.id,
    attempt: p.attempt,
    step: p.step,
    phase: p.phase,
    output: p.output,
  }));
  const documents = prior
    .filter((p) => upstream.has(p.id))
    .flatMap((p) => recoveredDocuments(p, source.number, context));
  if (documents.some((d) => d.provenance === 'retained sections'))
    gaps.add('design title blocks and unretained sections');
  if (documents.some((d) => d.provenance === 'rendered plan'))
    gaps.add('historical plan edits, skips and status');
  const reviewer = context.revision?.reviewer;
  const feedback = reviewer
    ? readReviewerVerdict(
        unique(
          source.attempts.filter((p) => p.id === reviewer),
          'reviewer',
        ).output,
      ).comments
    : null;
  if (
    context.revision &&
    inventory(feedback, 'reviewer').digest !== context.revision.comment.digest
  )
    throw new Error('Changed revision evidence');
  const areaRevisions =
    z
      .array(functionalAreaListRevisionSchema)
      .safeParse(source.document['areaListRevisions'])
      .data?.filter((r) => r.activityRecordId && upstream.has(r.activityRecordId)) ?? [];
  const call = callOf(source, a, context, feedback, gaps);
  const frozen = source.generation === a.input['completionGeneration'];
  if (!frozen) gaps.add('matching generation of frozen settings and definitions');
  return {
    format: 'offline-activity-input@1',
    live: false,
    selection: {
      cr: source.cr,
      repository: source.repository,
      number: source.number,
      record: a.id,
      attempt: a.attempt,
      head: a.head,
      run: a.run,
      generation: a.input['completionGeneration'] ?? null,
    },
    provenance: {
      schema: source.schemaVersion,
      cutoff: source.cutoff,
      recordedInput: sha256(canonicalJson(a.input)),
      records: context.records,
      revision: context.revision,
      call: call.origin,
      budget: context.ownership,
      documents: 'retained section bytes and current Core renderers over referenced outputs',
      settings: 'frozen snapshot at capture',
      index: 'HEAD tree fallback',
      branch: 'request at capture',
    },
    input: call.input,
    execution: a.input['execution'],
    limits:
      z
        .object({
          maxTurns: z.number().nullish(),
          maxBudgetUsd: z.number().nullish(),
          taskBudgetTokens: z.number().nullish(),
        })
        .safeParse(a.caps).data ?? null,
    records,
    areaRevisions,
    documents,
    settings: frozen ? source.settings : null,
    definitions: frozen ? source.definitions : null,
    gaps: [...gaps],
  };
}
