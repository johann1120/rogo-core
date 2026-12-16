// The feature contract a model analysis runs under (_plans/cr-retro/run-analysis-service.md,
// 6.4): one per analysis kind. Its session tool server is `run_record` — the record tools the kind
// may use, and its submit — and its gate refuses a citation that does not resolve in the record or
// the code, so the model tries again. Read-only: no write tool, `writesWorktree` unset
// (rule.run-analysis-read-only).

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import type {
  ContractSessionConfig,
  FeatureContract,
  FeatureGateContextInput,
  FeatureToolsInput,
  GateFinding,
  StructuredOutput,
} from '../../../../change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  DraftState,
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../../../change-requests/core/structured-contract/index.js';
import { lookup, structuredLocator } from '../../../../shared/core/domain/citation/index.js';
import { RecordViewBuilder } from '../checks/view-builder.js';
import type { Asker } from '../domain/asker.js';
import { getRunAnalysisReads } from '../model/reads.js';
import {
  buildRecordTools,
  commitsOf,
  DEFAULT_READ_BUDGET,
  RECORD_TOOLS_SERVER,
} from '../model/record-tools.js';
import { AnalysisContextTools } from './context-tools.js';
import { type AnalysisKind, type Citation, type NullRecord, readsCode } from './kind.js';

export const SUBMIT_ANALYSIS = 'submit_analysis';
// The dry run of the submit (model-step-tools 10.5): its schema and its citations checked, nothing
// saved — the same gate, before the submit.
export const CHECK_ANSWER = 'check_answer';

// What the activity tells the run (its step parameters): who asked, about which records, and
// how much it may read.
export interface AnalysisRunParameters {
  analysisId: string;
  asker: Asker;
  recordIds: string[];
  question: string;
  readBudget?: number;
}

interface RecordIndex {
  repositoryId: string | null;
  roles: Set<string>;
  attempts: Set<string>;
  sessions: Set<string>;
  commits: Set<string>;
  files: Map<string, ReadonlySet<string> | null>;
}

export interface AnalysisGateContext {
  // Which analysis and which records the kind's own check is told of (`AnalysisCheckInput`).
  analysisId?: string;
  question: string;
  recordIds?: readonly string[];
  defaultRecordId: string | null;
  records: Map<string, RecordIndex>;
  // What the kind's `prepareCheck` read for the payload being judged; absent before it ran.
  checkFacts?: unknown;
}

function parametersOf(input: FeatureToolsInput): AnalysisRunParameters {
  const p = input.stepParameters as unknown as Partial<AnalysisRunParameters>;
  if (p.asker === undefined || !Array.isArray(p.recordIds)) {
    throw new Error('a run analysis is told who asked and which records (its step parameters)');
  }
  return {
    analysisId: p.analysisId ?? input.owner.id,
    asker: p.asker,
    recordIds: p.recordIds,
    question: p.question ?? '',
    ...(p.readBudget !== undefined && { readBudget: p.readBudget }),
  };
}

async function indexOf(recordIds: readonly string[]): Promise<Map<string, RecordIndex>> {
  const reads = getRunAnalysisReads();
  const builder = new RecordViewBuilder(reads.reader);
  const out = new Map<string, RecordIndex>();
  for (const recordId of recordIds) {
    const view = await builder.build(recordId);
    if (view === null) continue;
    const commits = commitsOf(view);
    const files = new Map<string, ReadonlySet<string> | null>();
    for (const sha of commits) {
      files.set(sha, view.repositoryId === null ? null : await reads.files(view.repositoryId, sha));
    }
    out.set(recordId, {
      repositoryId: view.repositoryId,
      roles: new Set(view.partRoles),
      attempts: new Set(view.attempts.flatMap((a) => [a.key, a.activityRecordId])),
      sessions: new Set(
        view.attempts.flatMap((a) =>
          a.sessions.flatMap((s) => (typeof s['id'] === 'string' ? [s['id']] : [])),
        ),
      ),
      commits,
      files,
    });
  }
  return out;
}

// What is wrong with one citation; null when it resolves.
// A citation's problem, under its rule's code (design-review-convergence 1.1).
// `reason` is the problem alone; the gate prefixes the citation's place.
function citationProblem(citation: Citation, ctx: AnalysisGateContext): GateFinding | null {
  const recordId = citation.recordId ?? ctx.defaultRecordId;
  const record = recordId === null ? undefined : ctx.records.get(recordId);
  if (record === undefined) {
    return problem(
      'citation_record_unknown',
      `record ${recordId ?? '(none)'} is not one this question reads`,
    );
  }
  return citation.kind === 'record'
    ? recordProblem(citation, record)
    : codeProblem(citation, record);
}

function recordProblem(citation: Citation, record: RecordIndex): GateFinding | null {
  const { role, attempt, session } = citation;
  if (role === undefined && attempt === undefined && session === undefined) {
    return problem(
      'record_citation_unanchored',
      'a record citation names a role, an attempt or a session',
    );
  }
  if (role !== undefined && !record.roles.has(role))
    return problem('record_part_unknown', `no part "${role}" in the record`);
  if (attempt !== undefined && !record.attempts.has(attempt))
    return problem('record_attempt_unknown', `no attempt "${attempt}" in the record`);
  if (session !== undefined && !record.sessions.has(session))
    return problem('record_session_unknown', `no session "${session}" in the record`);
  return null;
}

// A code citation is looked up by the one citation reader
// (_plans/one-citation-reader-and-shared-helpers.md, 4.7) in the commit's files: its path
// normalised (`./src/a.ts`, `src\a.ts`), a directory found by the files under it, a path outside
// the repository missing. A commit the clone does not have is not checked (`found: null`, D17):
// "we could not look" is no evidence the answer is wrong, and the model could not fix it.
function codeProblem(citation: Citation, record: RecordIndex): GateFinding | null {
  const { commit, path } = citation;
  if (commit === undefined || path === undefined)
    return problem('code_citation_unanchored', 'a code citation names a commit and a path');
  if (!record.commits.has(commit))
    return problem('code_commit_unknown', `commit ${commit} is not one the record names`);
  const files = record.files.get(commit) ?? null;
  const found = lookup(
    structuredLocator({ path }),
    { atCommit: { commit, files } },
    { need: 'path' },
  );
  return found.found === false
    ? problem('code_path_missing', `${path} does not exist at ${commit}`)
    : null;
}

function problem(code: string, reason: string): GateFinding {
  return { code, reason };
}

// Every citation's problem, its place in the answer prefixed to the reason.
function citationFindings<TPayload>(
  kind: AnalysisKind<TPayload>,
  payload: TPayload,
  ctx: AnalysisGateContext,
): GateFinding[] {
  return kind.answerOf(payload).citations.flatMap((citation, i) => {
    const found = citationProblem(citation, ctx);
    return found === null
      ? []
      : [{ code: found.code, reason: `citations[${String(i)}]: ${found.reason}` }];
  });
}

// The kind's own check of a payload, on the facts its `prepareCheck` read (none for a kind
// without one).
function kindFindings<TPayload>(
  kind: AnalysisKind<TPayload>,
  payload: TPayload,
  ctx: AnalysisGateContext,
): GateFinding[] {
  return kind.check?.(payload, ctx.checkFacts) ?? [];
}

// Every finding the gate refuses a payload on: its citations', then the kind's own.
function gateFindingsOf<TPayload>(
  kind: AnalysisKind<TPayload>,
  payload: TPayload,
  ctx: AnalysisGateContext,
): GateFinding[] {
  return [...citationFindings(kind, payload, ctx), ...kindFindings(kind, payload, ctx)];
}

// The gate context extended with what the kind's `prepareCheck` read for this payload — the one
// read both the submit (`prepareGate`) and the dry run make. On the submit a read that throws is
// the engine's to log, and the payload is judged unextended (`prepareGate`'s contract).
async function withCheckFacts<TPayload>(
  kind: AnalysisKind<TPayload>,
  payload: TPayload,
  ctx: AnalysisGateContext,
): Promise<AnalysisGateContext> {
  if (kind.prepareCheck === undefined) return ctx;
  const checkFacts = await kind.prepareCheck(payload, {
    analysisId: ctx.analysisId ?? '',
    question: ctx.question,
    recordIds: ctx.recordIds ?? [],
  });
  return { ...ctx, checkFacts };
}

// The dry run's read: as the submit's, a read that throws judges the payload unextended, so the
// kind's check skips what it was not given ("not checked", never a refusal).
async function dryRunFacts<TPayload>(
  kind: AnalysisKind<TPayload>,
  payload: TPayload,
  ctx: AnalysisGateContext,
  onError: (error: unknown) => void,
): Promise<AnalysisGateContext> {
  try {
    return await withCheckFacts(kind, payload, ctx);
  } catch (error) {
    onError(error);
    return ctx;
  }
}

function saysOf(citations: number, findings: number): string {
  if (citations > 0) {
    const plural = citations === 1 ? '' : 's';
    return `${String(citations)} citation${plural} would be refused; run_parts lists what a citation may name.`;
  }
  if (findings > 0) {
    const plural = findings === 1 ? '' : 's';
    return `${String(findings)} problem${plural} with the answer would be refused; fix each one, then check again.`;
  }
  return 'The answer fits and every citation resolves: submit it with submit_analysis.';
}

// What `submit_analysis` would say of `input`: its schema's problems, then every citation that does
// not resolve, by the gate's own `citationFindings`, then the kind's own check on the facts its
// `prepareCheck` read. Saves nothing.
async function checkAnswer<TPayload>(
  kind: AnalysisKind<TPayload>,
  params: Pick<AnalysisRunParameters, 'analysisId' | 'question' | 'recordIds'>,
  input: Record<string, unknown>,
): Promise<unknown> {
  const { recordIds } = params;
  const parsed = kind.schema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      schema: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
      citations: [],
      says: 'The answer does not fit the submit’s schema; fix each problem, then check again.',
    };
  const base: AnalysisGateContext = {
    analysisId: params.analysisId,
    question: params.question,
    recordIds,
    defaultRecordId: recordIds.at(0) ?? null,
    records: await indexOf(recordIds),
  };
  const unread: { message: string | null } = { message: null };
  const ctx = await dryRunFacts(kind, parsed.data, base, (error) => {
    unread.message = errorMessage(error);
  });
  const citations = citationFindings(kind, parsed.data, ctx);
  const findings = kindFindings(kind, parsed.data, ctx);
  return {
    ok: citations.length === 0 && findings.length === 0,
    schema: [],
    citations,
    ...(kind.check !== undefined && { findings }),
    ...(unread.message !== null && {
      notChecked: `the answer's references could not be read: ${unread.message}`,
    }),
    says: saysOf(citations.length, findings.length),
  };
}

// The first record the question reads, with an attempt (`<id>#<n>`) and a part it holds.
function nullRecordOf(ctx: AnalysisGateContext): NullRecord {
  const recordId = ctx.defaultRecordId;
  const record = recordId === null ? undefined : ctx.records.get(recordId);
  if (record === undefined) return { recordId, attempt: null, role: null };
  const roles = [...record.roles];
  return {
    recordId,
    attempt: [...record.attempts].find((a) => a.includes('#')) ?? null,
    role: roles.includes('cr') ? 'cr' : (roles.at(0) ?? null),
  };
}

// `contextTools`: the registry the kind's context tool sets are built from (the kinds registry's,
// `AnalysisKindRegistry.contextTools`); a kind that mounts none needs none.
export function analysisContractOf<TPayload>(
  kind: AnalysisKind<TPayload>,
  contextTools: AnalysisContextTools = new AnalysisContextTools(),
): FeatureContract<TPayload, AnalysisGateContext> {
  const contextSets = kind.contextTools ?? [];
  const toolNames = [...kind.tools, ...contextTools.toolNames(contextSets)].map((tool) =>
    toolWireName(RECORD_TOOLS_SERVER, tool),
  );
  return {
    runs: 'feature',
    id: kind.id,
    activityType: 'run_analysis',
    serverName: RECORD_TOOLS_SERVER,
    submitTool: SUBMIT_ANALYSIS,
    schema: kind.schema,
    buildTools(input: FeatureToolsInput): ContractSessionConfig<TPayload> {
      const params = parametersOf(input);
      const state = new DraftState<TPayload>(kind.id);
      const tools = buildRecordTools(
        getRunAnalysisReads(),
        {
          asker: params.asker,
          recordIds: params.recordIds,
          readBudget: params.readBudget ?? DEFAULT_READ_BUDGET,
          ...(input.responseLimit !== undefined && { responseLimit: input.responseLimit }),
        },
        kind.tools,
      );
      const context = contextTools.build(contextSets, {
        analysisId: params.analysisId,
        asker: params.asker,
        recordIds: params.recordIds,
      });
      const submit = buildSubmitTool<TPayload>({
        contract: { schema: kind.schema, submitTool: SUBMIT_ANALYSIS },
        description:
          'Submit the answer. Every citation must resolve in the record or the code; the gate returns each one that does not.',
        inputSchemaShape: kind.shape,
        state,
        mergeDraft: input.mergeDraft,
      });
      const check: SessionToolDefinition = {
        name: CHECK_ANSWER,
        description:
          'A dry run of submit_analysis: the answer checked against its schema and every citation against the record and the code, each problem returned. Nothing is saved; submit_analysis still submits.',
        inputSchema: kind.shape,
        handler: (answer) => checkAnswer(kind, params, answer),
      };
      return {
        sessionTools: {
          serverName: RECORD_TOOLS_SERVER,
          tools: [...tools, ...context, check, submit],
        },
        state,
      };
    },
    async buildGateContext(input: FeatureGateContextInput): Promise<AnalysisGateContext> {
      const params = parametersOf(input);
      return {
        analysisId: params.analysisId,
        question: params.question,
        recordIds: params.recordIds,
        defaultRecordId: params.recordIds.at(0) ?? null,
        records: await indexOf(params.recordIds),
      };
    },
    ...(kind.prepareCheck !== undefined && {
      prepareGate: (payload: TPayload, ctx: AnalysisGateContext) =>
        withCheckFacts(kind, payload, ctx),
    }),
    gate(payload, ctx) {
      const problems = gateFindingsOf(kind, payload, ctx);
      return problems.length === 0 ? null : problems.map((p) => p.reason).join('\n');
    },
    gateFindings: (payload, ctx) => gateFindingsOf(kind, payload, ctx),
    render: () => [],
    scenarios: ['minimal', 'full'],
    nullPayload: (_scenario, ctx) => kind.nullPayload(ctx.question, nullRecordOf(ctx)),
    toOutput(payload): StructuredOutput {
      const answer = kind.answerOf(payload);
      return {
        shape: 'structured',
        summary: answer.text.slice(0, 200),
        contractId: kind.id,
        // The payload as submitted: the analyst parses it back with the kind's schema.
        payload: payload as unknown as Record<string, unknown>,
        documents: [],
      };
    },
    allowedTools: [
      ...toolNames,
      toolWireName(RECORD_TOOLS_SERVER, CHECK_ANSWER),
      toolWireName(RECORD_TOOLS_SERVER, SUBMIT_ANALYSIS),
      ...(readsCode(kind.code) ? ['Read', 'Grep', 'Glob'] : []),
    ],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    // Run tools this step mounts (model-step-tools 1.1): its dry run (3.1).
    stepTools: ['check_submission'],
  };
}
