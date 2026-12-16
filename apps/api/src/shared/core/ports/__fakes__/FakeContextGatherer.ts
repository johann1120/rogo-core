// In-memory ContextGatherer. Reads CR file content from the same fake
// worktree Map that FakeGitService.writeFile populates — no `fs` calls.
// Mirrors the real gatherer's directive switch but on `store.worktrees`
// instead of the filesystem.

import type { AgentContext, PhaseContext } from '../../../../agent-execution/core/domain/agent.js';
import { savedCompletionForRun } from '../../../../change-requests/core/completion/saved-read.js';
import {
  crDocsDirRel as crDocsDirRelOf,
  crDocumentsProfileRel,
} from '../../../../change-requests/core/deliverables/index.js';
import { contextRequirementsSchema } from '../../../../change-requests/core/domain/context-requirement-schema.js';
import {
  crFunctionalAreasOf,
  currentFunctionalAreaList,
} from '../../../../change-requests/core/domain/functional-area-list.js';
import type { GatherContextParams } from '../../../../change-requests/core/domain/inputs.js';
import {
  collectPriorOutput,
  type PriorOutputDirective,
  type UpstreamReads,
} from '../../../../change-requests/core/domain/prior-output.js';
import {
  parsePackageScripts,
  requiredScriptFile,
  requiredVerificationFacts,
} from '../../../../change-requests/core/domain/required-verification-facts.js';
import { readRequiredVerificationScripts } from '../../../../change-requests/core/domain/verification-settings.js';
import { readGateDefinition } from '../../../../change-requests/core/gate-history/definition.js';
import { passedDownBriefFor } from '../../../../change-requests/core/levels/passed-down.js';
import { redoInstructionsFor } from '../../../../change-requests/core/pipeline/redo/applied.js';
import type { IContextGatherer } from '../../../../change-requests/core/ports/ContextGatherer.port.js';
import { findCrStore } from '../../../../change-requests/core/ports/CrStore.port.js';
import { getRedoRequests } from '../../../../change-requests/core/ports/RedoRequests.port.js';
import { exactGatherContextOf } from '../../../../change-requests/core/review-protocol/gather-upstream.js';
import { priorOutputDirectivesAt } from '../../../../change-requests/core/review-protocol/roster.js';
import { toldUpstream } from '../../../../change-requests/core/review-protocol/upstream-reads.js';
import { triageLocations } from '../../../../change-requests/core/structured-contract/prior-outputs.js';
import {
  contractAnswersObligations,
  contractAttestsCode,
  contractAttestsObligations,
} from '../../../../change-requests/core/structured-contract/registry.js';
import { compileAreaIndexFromFiles } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import {
  areaMapBrief,
  unclaimedFoldersNear,
} from '../../../../governance/core/code-map-driven-governance/brief.js';
import { resolveCrReadScope } from '../../../../governance/core/code-map-driven-governance/cr-read-scope.js';
import { decisionQueryAreas } from '../../../../governance/core/design-decision-driven-governance/relevance.js';
import { resolveDocumentsForActivity } from '../../../../governance/core/document-driven-governance/resolve.js';
import {
  blockingClaimsOf,
  producerLedgersOf,
} from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import { ChangeRequestNotFoundError } from '../../domain/errors.js';
import type { ChangeRequest } from '../../domain/types.js';
import { type InMemoryStore, worktreeKey } from './store.js';

// An activity can only run on a CR that has its branch; null is the window
// between the row insert and the worktree, and nothing runs in it.
function recordedBranch(cr: ChangeRequest): string {
  if (cr.featureBranchName === null) throw new Error(`CR ${cr.id} has no feature branch`);
  return cr.featureBranchName;
}

const CR_DOC_FILES: Record<
  'requirements_doc' | 'design_doc' | 'plan_doc' | 'phase_plan_doc',
  { file: string; field: 'requirements' | 'design' | 'plan' | 'phasePlan' }
> = {
  requirements_doc: { file: 'requirements.md', field: 'requirements' },
  // The design moved into `design/` when it became a rendered document set
  // (design-stage req §3) — the same move `assessment/` made, and for the
  // same reason: three analyst-role activities used to collide on one
  // filename in the CR docs root.
  design_doc: { file: 'design/design.md', field: 'design' },
  plan_doc: { file: 'plan.yaml', field: 'plan' },
  phase_plan_doc: { file: 'phase-plan.md', field: 'phasePlan' },
};

export class FakeContextGatherer implements IContextGatherer {
  constructor(private readonly store: InMemoryStore) {}

  async gather(params: GatherContextParams): Promise<AgentContext> {
    const cr = this.store.changeRequests.get(params.changeRequestId);
    if (!cr) throw new ChangeRequestNotFoundError(params.changeRequestId);

    const repo = this.store.repositories.get(cr.repositoryId);
    if (!repo) throw new Error(`Repository ${cr.repositoryId} not found`);

    const activity = this.store.activities.get(params.activityType);
    if (!activity) throw new Error(`Activity ${params.activityType} not found`);

    const worktreePath = `/fake/repos/${cr.repositoryId}/worktrees/cr-${cr.id}`;
    const crDocsDirRel = crDocsDirRelOf(cr.crNumber, cr.slug);
    const crDocsDir = `${worktreePath}/${crDocsDirRel}`;
    const wt = this.store.worktrees.get(worktreeKey(cr.repositoryId, cr.id));

    const files: AgentContext['files'] = {
      requirements: null,
      design: null,
      plan: null,
      phasePlan: null,
    };

    let phase: PhaseContext | null = null;
    if (params.phaseId !== undefined) {
      const row = this.store.implementationPhases.get(params.phaseId);
      if (row) {
        const total = [...this.store.implementationPhases.values()].filter(
          (p) => p.changeRequestId === cr.id,
        ).length;
        phase = {
          phaseId: row.id,
          phaseNumber: row.phaseNumber,
          totalPhases: total,
          description: row.description ?? '',
          files: [],
          steps: [],
        };
      }
    }

    const requirements = contextRequirementsSchema.parse(activity.contextRequirements);
    const definition = await definitionForExactParams(params);
    const exact = await exactGatherContextOf(params, cr.id, definition, {});
    const priorOutputs = exact.priorOutputs;
    // Resolved after the loop, same as the real gatherer: read scope and
    // decision retrieval need the CR's areas, which need `prior_output`
    // collected first.
    const scopePrefixes: string[] = [];
    let wantsDecisionMemory = false;
    let wantsAreaMap = false;
    let documentsMode: 'resolve' | 'pinned' | null = null;
    for (const req of requirements) {
      switch (req.kind) {
        case 'area_map': {
          wantsAreaMap = true;
          break;
        }
        case 'requirements_doc':
        case 'design_doc':
        case 'plan_doc':
        case 'phase_plan_doc': {
          const meta = CR_DOC_FILES[req.kind];
          const content = wt?.files.get(`${crDocsDirRel}/${meta.file}`);
          files[meta.field] = content ?? null;
          break;
        }
        case 'source_files_in_phase': {
          // No-op (mirrors the real ContextGatherer; phase.files stays []).
          break;
        }
        case 'prior_output': {
          // A directive on a side of the run's gate (`of`) reads the default tables' gate.
          await collectPriorOutputs(
            priorOutputs,
            req,
            params.activityType,
            cr.id,
            exact.upstreamReads,
          );
          break;
        }
        case 'design_docs': {
          // The fake worktree is a flat Map, so "list the directory" is a
          // key-prefix scan.
          files.designDocs = [...(wt?.files.keys() ?? [])]
            .filter((key) => key.startsWith(`${crDocsDirRel}/design/`) && key.endsWith('.md'))
            .toSorted((a, b) => a.localeCompare(b));
          break;
        }
        case 'decision_memory': {
          wantsDecisionMemory = true;
          break;
        }
        case 'read_scope': {
          scopePrefixes.push(req.prefix);
          break;
        }
        case 'documents': {
          documentsMode = req.mode;
          break;
        }
      }
    }

    const areas = crFunctionalAreasOf(await currentFunctionalAreaList(cr.id), priorOutputs);
    if (scopePrefixes.length > 0) {
      // The fake worktree is a flat Map, so "list the repo" is its key set.
      // Everything past this point is the SAME code production runs — that is
      // the whole point of routing both through `resolveCrReadScope`.
      const allPaths = [...(wt?.files.keys() ?? [])];
      const scope = await resolveCrReadScope(
        { allPaths, read: (relPath) => Promise.resolve(wt?.files.get(relPath) ?? null) },
        areas,
        scopePrefixes,
      );
      files.readScope = scope.files;
    }

    let decisionMemory: AgentContext['decisionMemory'] = [];
    if (wantsDecisionMemory) {
      // The same query production builds: the classification widened to every
      // functional area that meets it (`decisionQueryAreas`), off the Map.
      const files = wt?.files ?? new Map<string, string>();
      const records = await getDecisionMemory().relevant(
        { changeRequestId: cr.id, worktreePath },
        {
          keywords: cr.title
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((word) => word.length > 3),
          ...(areas !== null && {
            areas: decisionQueryAreas(
              await compileAreaIndexFromFiles([...files.keys()], (relPath) =>
                Promise.resolve(files.get(relPath) ?? null),
              ),
              [areas.primary, ...areas.touched],
            ),
          }),
        },
      );
      decisionMemory = records.map((record) => ({
        id: record.id,
        path: record.sourceFile,
        summary: `${record.status}: ${record.title} — ${record.decision}`,
      }));
    }

    const areaMap = await areaMapIfWanted(wantsAreaMap, wt?.files ?? new Map(), priorOutputs);

    // Same shared resolution production runs, over the Map instead of disk.
    let documents: AgentContext['documents'] = null;
    if (documentsMode !== null) {
      documents = await resolveDocumentsForActivity({
        source: {
          allPaths: [...(wt?.files.keys() ?? [])],
          read: (relPath) => Promise.resolve(wt?.files.get(relPath) ?? null),
        },
        worktreePath,
        activityType: params.activityType,
        mode: documentsMode,
        areas,
        profileRelPath: crDocumentsProfileRel(cr.crNumber, cr.slug),
        audit: {
          changeRequestId: cr.id,
          activityRecordId: params.activityRecordId,
          phaseId: phase?.phaseId ?? null,
          correlationId: params.correlationId,
          panel: params.panel,
        },
        producerClaims: blockingClaimsOf(priorOutputs),
        producerLedgers: producerLedgersOf(priorOutputs),
        attestsUpstream: contractAttestsObligations(activity.structuredContract),
        attestsCode: contractAttestsCode(activity.structuredContract),
        filesConformance: contractAnswersObligations(activity.structuredContract),
        position: {
          repositoryId: cr.repositoryId,
          changeRequestId: cr.id,
          branch: recordedBranch(cr),
          crDocsDirRel,
          phaseId: params.phaseId ?? null,
        },
      });
    }

    // Same as the real gatherer: a redo's instructions, first cycle only (stage 4, 9a).
    const redoInstructions = redoInstructionsFor(
      await getRedoRequests().list(cr.id),
      params.stepKey,
      new Date(),
    );

    // Same as the real gatherer: the note_downs passed down to this level (design-levels-adoption
    // 8.1), read off the same prior-output reader.
    const passedDown = await passedDownFieldOf(cr.id, params.activityType, exact.upstreamReads);

    return {
      ...exact.fields,
      ...(await savedCompletionForRun(
        cr.id,
        params.activityRecordId,
        exact.upstreamReads,
        findCrStore()?.attempts,
        exact.records?.find((record) => record.id === params.activityRecordId),
      )),
      correlationId: params.correlationId,
      activityType: params.activityType,
      activityRecordId: params.activityRecordId,
      changeRequestId: cr.id,
      changeRequestNumber: cr.crNumber,
      changeRequestTitle: cr.title,
      changeRequestSlug: cr.slug,
      changeRequestBranch: recordedBranch(cr),
      repositoryId: repo.id,
      repositoryName: repo.name,
      worktreePath,
      crDocsDir,
      stepKey: params.stepKey,
      activityRole: activity.role,
      activityOutputShape: activity.outputShape,
      structuredContract: activity.structuredContract,
      files,
      priorOutputs,
      stepParameters: params.parameters ?? {},
      decisionMemory,
      documents,
      reviewComments: params.priorComments ?? [],
      history: '',
      ...(redoInstructions !== null && { redoInstructions }),
      ...passedDown,
      phase,
      // The analyst's classification, never the requester's guess (R5.7);
      // null when this activity did not ask for the intake output.
      areas,
      ...(areaMap !== undefined && { areaMap }),
      // The repository's required verification as facts (developer-loop-speed-and-judge-
      // convergence 5.2), the package scripts read off the fake worktree's `package.json`.
      ...requiredVerificationOf(repo.settings, wt?.files ?? new Map<string, string>()),
      agentConfig: params.agentConfig,
    };
  }
}

async function definitionForExactParams(params: GatherContextParams) {
  return toldUpstream(params) ? readGateDefinition(params.changeRequestId) : null;
}

async function passedDownFieldOf(
  changeRequestId: string,
  activityType: string,
  upstream?: UpstreamReads,
): Promise<Pick<AgentContext, 'passedDown'>> {
  const text = await passedDownBriefFor(changeRequestId, activityType, undefined, upstream);
  return text === null ? {} : { passedDown: text };
}

function requiredVerificationOf(
  settings: Record<string, unknown>,
  files: ReadonlyMap<string, string>,
): Pick<AgentContext, 'requiredVerification'> {
  const packageJson = files.get('package.json');
  const scriptFiles = new Map<string, string>();
  for (const script of readRequiredVerificationScripts(settings).scripts) {
    const file = requiredScriptFile(script.command);
    const content = file === null ? undefined : files.get(file);
    if (file !== null && content !== undefined) scriptFiles.set(file, content);
  }
  const facts = requiredVerificationFacts(
    settings,
    packageJson === undefined ? {} : parsePackageScripts(packageJson),
    scriptFiles,
  );
  return facts.length === 0 ? {} : { requiredVerification: facts };
}

// The same compile production runs, off the Map instead of disk, and the
// same unclaimed-neighbourhood read seeded by the triage's locations.
async function areaMapIfWanted(
  wanted: boolean,
  files: ReadonlyMap<string, string>,
  priorOutputs: Record<string, Record<string, unknown>>,
): Promise<AgentContext['areaMap']> {
  if (!wanted) return undefined;
  const allPaths = [...files.keys()];
  const index = await compileAreaIndexFromFiles(allPaths, (relPath) =>
    Promise.resolve(files.get(relPath) ?? null),
  );
  const seeds = triageLocations(priorOutputs);
  return areaMapBrief(
    index,
    seeds.length === 0 ? [] : unclaimedFoldersNear(index, allPaths, seeds),
  );
}

// One declared `prior_output` directive into the map, as the real gatherer collects it: a directive
// on a side of the run's gate (`of`) names the default tables' gate's doers.
async function collectPriorOutputs(
  into: Record<string, Record<string, unknown>>,
  directive: PriorOutputDirective,
  activityType: string,
  changeRequestId: string,
  upstream?: UpstreamReads,
): Promise<void> {
  for (const named of priorOutputDirectivesAt(directive, activityType))
    await collectPriorOutput(into, named, activityType, changeRequestId, upstream);
}
