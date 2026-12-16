// The Improvement Suggestion Service (_plans/tech-debt-from-retros/top-improvements-tool.md,
// phase 6; arch.improvement-suggestions): starts one suggestion run — the candidate pre-pass over
// the open retrospective findings, the history row, and one `improvement_suggestions@1` analysis —
// at most one at a time per scope, under the scope's lease; and reads a run and the history. A
// run's state, answer and cost are its analysis's, read and never copied. It files nothing.

import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import type { Analysis, AnalysisState } from '../run-analysis/domain/analysis.js';
import type { Asker } from '../run-analysis/domain/asker.js';
import type { RunAnalysisService } from '../run-analysis/RunAnalysisService.js';
import type { FindingsTarget } from '../run-retrospectives/domain.js';
import type {
  FindingAcross,
  RunRetrospectiveService,
} from '../run-retrospectives/RunRetrospectiveService.js';
import {
  candidatesOf,
  type FindingGroup,
  groupFindings,
  historyFrom,
  type PastRun,
} from './candidates.js';
import {
  type Candidate,
  IMPROVEMENT_SUGGESTIONS_KIND,
  type ImprovementSuggestion,
  scopeKeyOf,
} from './domain.js';
import { primerOf } from './kind.js';
import type {
  ImprovementSuggestionStore,
  SuggestionPageCursor,
} from './ports/ImprovementSuggestionStore.port.js';
import type { RogoRepository } from './reads.js';

export const SUGGESTION_SERVICE = 'improvement-suggestions';
const DEFAULT_N = 3;
const DEFAULT_WINDOW_MS = 30 * 24 * 60 * 60_000;
const FINDINGS_PAGE = 200;
// The pages of open findings one start reads, at most (200 each).
const FINDINGS_PAGES_MAX = 50;
// The records the analysis reads: the candidates' latest, at most.
const RECORDS_MAX = 20;
// The newest runs of a scope a start looks at for one still running, and for the history.
const RUNNING_LOOKBACK = 5;
const HISTORY_RUNS = 20;
const LEASE_TTL_MS = 120_000;
// How long a start that found the scope's lease taken waits for that run's row.
const IN_PROGRESS_WAIT_MS = 3000;
const IN_PROGRESS_POLL_MS = 100;
const ENDED: ReadonlySet<AnalysisState> = new Set(['answered', 'failed', 'unavailable']);

export type SuggestionRefusal =
  | 'SYSTEMS_NOT_ALLOWED'
  | 'OUTSIDE_CUSTOMER'
  | 'NOT_FOUND'
  | 'IN_PROGRESS'
  | 'VALIDATION_FAILED';

export class SuggestionRefusedError extends Error {
  constructor(
    readonly code: SuggestionRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'SuggestionRefusedError';
  }
}

// Who asks: their recorded id, whether they are a System, and the customer their call is pinned
// to (null: none — the operator, across every customer).
export interface SuggestionCaller {
  id: string;
  system: boolean;
  pinnedCustomerId: string | null;
}

export interface StartSuggestions {
  n?: number;
  since?: Date;
  until?: Date;
  target?: FindingsTarget;
  customerId?: string;
}

export interface ImprovementSuggestionDeps {
  store: ImprovementSuggestionStore;
  retrospectives: Pick<RunRetrospectiveService, 'findingsAcross' | 'retrospectiveCount'>;
  analysis: Pick<RunAnalysisService, 'ask' | 'answerOf'>;
  rogoRepository: () => Promise<RogoRepository | null>;
  logger: Logger;
  holder?: string;
  newId?: () => string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export interface StartedSuggestions {
  // False when a run of the scope was still going: this is that one.
  created: boolean;
  suggestion: ImprovementSuggestion;
}

// A top item with the findings and change requests of the candidates it covers.
export interface SuggestionItemView {
  rank: number;
  title: string;
  why: string;
  suggestedChange: string;
  confidence: string;
  groupKeys: string[];
  findings: string[];
  crs: Candidate['crs'];
}

export interface SuggestionView {
  id: string;
  askedBy: string;
  customerId: string | null;
  params: ImprovementSuggestion['params'];
  createdAt: string;
  analysisId: string | null;
  // The analysis's; `answered` with nothing for a run that had no candidates.
  state: AnalysisState;
  error: string | null;
  candidates: { given: number; counted: number };
  top: SuggestionItemView[];
  excluded: unknown[];
  costUsd: number | null;
  durationMs: number | null;
}

export interface SuggestionHistoryEntry {
  id: string;
  createdAt: string;
  n: number;
  state: AnalysisState;
  topTitles: string[];
}

export interface SuggestionHistoryPage {
  runs: SuggestionHistoryEntry[];
  // `<ISO time>.<id>` of the last run listed; null when the page came back short.
  next: string | null;
}

const sleepFor = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export class ImprovementSuggestionService {
  private readonly newId: () => string;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: ImprovementSuggestionDeps) {
    this.newId = deps.newId ?? (() => randomUUID());
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? sleepFor;
  }

  // ── start (6.1) ──

  async start(input: StartSuggestions, caller: SuggestionCaller): Promise<StartedSuggestions> {
    if (caller.system) {
      throw new SuggestionRefusedError(
        'SYSTEMS_NOT_ALLOWED',
        'improvement suggestions read across customers: a person asks for them, never a System',
      );
    }
    const customerId = scopeOf(input.customerId, caller);
    const params = this.paramsOf(input);
    const scopeKey = scopeKeyOf(customerId);
    const holder = `${this.deps.holder ?? SUGGESTION_SERVICE}:${this.newId()}`;
    if (!(await this.deps.store.takeLease(scopeKey, holder, LEASE_TTL_MS))) {
      return { created: false, suggestion: await this.inProgress(customerId) };
    }
    try {
      const running = await this.running(customerId);
      if (running !== null) return { created: false, suggestion: running };
      return { created: true, suggestion: await this.begin(params, customerId, caller) };
    } finally {
      await this.deps.store.releaseLease(scopeKey, holder);
    }
  }

  private paramsOf(
    input: StartSuggestions,
  ): Required<Pick<StartSuggestions, 'n' | 'since'>> & StartSuggestions {
    const n = input.n ?? DEFAULT_N;
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      throw new SuggestionRefusedError('VALIDATION_FAILED', '`n` is a whole number from 1 to 10');
    }
    const end = input.until ?? this.now();
    const since = input.since ?? new Date(end.getTime() - DEFAULT_WINDOW_MS);
    if (since >= end) {
      throw new SuggestionRefusedError('VALIDATION_FAILED', '`since` must be before `until`');
    }
    return { ...input, n, since };
  }

  // The run the start that holds the scope's lease is making: its row, once written.
  private async inProgress(customerId: string | null): Promise<ImprovementSuggestion> {
    for (let waited = 0; waited <= IN_PROGRESS_WAIT_MS; waited += IN_PROGRESS_POLL_MS) {
      const running = await this.running(customerId);
      if (running !== null) return running;
      await this.sleep(IN_PROGRESS_POLL_MS);
    }
    throw new SuggestionRefusedError(
      'IN_PROGRESS',
      'a suggestion run is starting in this scope; read it with improvements_read',
    );
  }

  // The scope's newest run whose analysis has not ended, read through the Run Analysis Service.
  private async running(customerId: string | null): Promise<ImprovementSuggestion | null> {
    for (const run of await this.deps.store.recent(customerId, RUNNING_LOOKBACK)) {
      if (run.analysisId === null) continue;
      const analysis = await this.deps.analysis.answerOf(run.analysisId);
      if (analysis !== null && !ENDED.has(analysis.state)) return run;
    }
    return null;
  }

  private async begin(
    params: StartSuggestions & { n: number; since: Date },
    customerId: string | null,
    caller: SuggestionCaller,
  ): Promise<ImprovementSuggestion> {
    const groups = groupFindings(await this.openFindings(params, customerId));
    const runsSince = await this.runsSince(groups, customerId);
    const history = historyFrom(await this.pastRuns(customerId));
    const candidates = candidatesOf(groups, history, runsSince, params.n);
    const stored = {
      askedBy: caller.id,
      customerId,
      params: {
        n: params.n,
        since: params.since.toISOString(),
        until: params.until?.toISOString() ?? null,
        ...(params.target !== undefined && { target: params.target }),
      },
      candidates,
    };
    if (candidates.given.length === 0) {
      return this.deps.store.create({ id: this.newId(), ...stored, analysisId: null });
    }
    const rogo = await this.deps.rogoRepository();
    const records = [...new Set(candidates.given.flatMap((c) => c.records.slice(0, 1)))].slice(
      0,
      RECORDS_MAX,
    );
    const asker: Asker =
      customerId === null
        ? { kind: 'service', name: SUGGESTION_SERVICE }
        : { kind: 'service', name: SUGGESTION_SERVICE, customerId };
    const analysis = await this.deps.analysis.ask(
      { recordIds: records },
      `What are the top ${String(params.n)} things to improve, from the retrospectives since ${stored.params.since}?`,
      asker,
      {
        kind: IMPROVEMENT_SUGGESTIONS_KIND,
        primer: primerOf(candidates, params.n, rogo),
        ...(customerId === null && { owner: 'none' as const }),
      },
    );
    const suggestion = await this.deps.store.create({
      id: this.newId(),
      ...stored,
      analysisId: analysis.id,
    });
    this.deps.logger.info(
      {
        suggestionId: suggestion.id,
        analysisId: analysis.id,
        customerId,
        candidates: candidates.given.length,
        counted: candidates.counted,
      },
      'improvement_suggestions.started',
    );
    return suggestion;
  }

  // Every open finding of the window and scope, every page.
  private async openFindings(
    params: StartSuggestions & { since: Date },
    customerId: string | null,
  ): Promise<FindingAcross[]> {
    const rows: FindingAcross[] = [];
    let after: Parameters<RunRetrospectiveService['findingsAcross']>[0]['after'];
    for (let page = 0; page < FINDINGS_PAGES_MAX; page += 1) {
      const read = await this.deps.retrospectives.findingsAcross({
        since: params.since,
        ...(params.until !== undefined && { until: params.until }),
        ...(customerId !== null && { customerId }),
        ...(params.target !== undefined && { target: params.target }),
        open: true,
        limit: FINDINGS_PAGE,
        ...(after !== undefined && { after }),
      });
      rows.push(...read.rows);
      if (read.next === null) break;
      after = read.next;
    }
    return rows;
  }

  // Each group's retrospectives of its types run in its scope since it was last seen.
  private async runsSince(
    groups: readonly FindingGroup[],
    customerId: string | null,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const group of groups) {
      const scopeCustomer = group.customerId ?? customerId;
      out.set(
        group.groupKey,
        await this.deps.retrospectives.retrospectiveCount({
          typeIds: group.typeIds,
          since: new Date(group.lastSeen),
          ...(scopeCustomer !== null && { customerId: scopeCustomer }),
          ...(group.repositoryId !== null && { repositoryId: group.repositoryId }),
        }),
      );
    }
    return out;
  }

  // The scope's past runs and their analyses' answers, for each candidate's history.
  private async pastRuns(customerId: string | null): Promise<PastRun[]> {
    const runs = await this.deps.store.recent(customerId, HISTORY_RUNS);
    return Promise.all(
      runs.map(async (run) => {
        const analysis =
          run.analysisId === null ? null : await this.deps.analysis.answerOf(run.analysisId);
        return { at: run.createdAt.toISOString(), answer: analysis?.answer ?? null };
      }),
    );
  }

  // ── reads (6.2) ──

  // A run (the scope's latest without an id), with its analysis's state and answer.
  async read(id: string | undefined, caller: SuggestionCaller): Promise<SuggestionView> {
    const scope = caller.pinnedCustomerId;
    const run =
      id === undefined ? await this.deps.store.latest(scope) : await this.deps.store.get(id);
    if (run === null) {
      throw new SuggestionRefusedError(
        'NOT_FOUND',
        id === undefined ? 'no suggestion run yet in this scope' : `no suggestion run ${id}`,
      );
    }
    if (scope !== null && run.customerId !== scope) {
      throw new SuggestionRefusedError(
        'OUTSIDE_CUSTOMER',
        'this conversation reads its own customer’s suggestion runs',
      );
    }
    const analysis =
      run.analysisId === null ? null : await this.deps.analysis.answerOf(run.analysisId);
    return viewOf(run, analysis);
  }

  // A scope's past runs, newest first, each with its state and top titles.
  async history(
    input: { limit?: number; after?: string },
    caller: SuggestionCaller,
  ): Promise<SuggestionHistoryPage> {
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 10), 1), 50);
    const after = input.after === undefined ? undefined : cursorOf(input.after);
    const runs = await this.deps.store.list({
      customerId: caller.pinnedCustomerId,
      limit,
      ...(after !== undefined && { after }),
    });
    const entries = await Promise.all(
      runs.map(async (run) => {
        const analysis =
          run.analysisId === null ? null : await this.deps.analysis.answerOf(run.analysisId);
        const view = viewOf(run, analysis);
        return {
          id: run.id,
          createdAt: view.createdAt,
          n: run.params.n,
          state: view.state,
          topTitles: view.top.map((item) => item.title),
        };
      }),
    );
    const last = runs.at(-1);
    return {
      runs: entries,
      next: runs.length === limit && last !== undefined ? cursorText(last) : null,
    };
  }
}

// The customer a call is for: the pinned one (a named other refused), else the named one, else
// every customer's.
function scopeOf(named: string | undefined, caller: SuggestionCaller): string | null {
  const pinned = caller.pinnedCustomerId;
  if (pinned !== null && named !== undefined && named !== pinned) {
    throw new SuggestionRefusedError(
      'OUTSIDE_CUSTOMER',
      'this conversation asks for its own customer’s suggestions',
    );
  }
  return named ?? pinned;
}

function cursorText(run: ImprovementSuggestion): string {
  return `${run.createdAt.toISOString()}.${run.id}`;
}

const CURSOR = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\.([\da-f-]{36})$/i;

function cursorOf(text: string): SuggestionPageCursor {
  const match = CURSOR.exec(text);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new SuggestionRefusedError(
      'VALIDATION_FAILED',
      '`after` is the `next` a previous page gave',
    );
  }
  return { createdAt: new Date(match[1]), id: match[2] };
}

function listOf(answer: Record<string, unknown> | null, field: 'top' | 'excluded'): unknown[] {
  const value = field === 'top' ? answer?.['top'] : answer?.['excluded'];
  return Array.isArray(value) ? value : [];
}

function viewOf(run: ImprovementSuggestion, analysis: Analysis | null): SuggestionView {
  const byKey = new Map(run.candidates.given.map((c) => [c.groupKey, c]));
  const answer = analysis?.state === 'answered' ? analysis.answer : null;
  const top = listOf(answer, 'top').map((raw) => {
    const item = raw as Omit<SuggestionItemView, 'findings' | 'crs'>;
    const covered = item.groupKeys.flatMap((key) => {
      const candidate = byKey.get(key);
      return candidate === undefined ? [] : [candidate];
    });
    const crs = new Map(covered.flatMap((c) => c.crs).map((cr) => [cr.id, cr]));
    return {
      ...item,
      findings: [...new Set(covered.flatMap((c) => c.findings))],
      crs: [...crs.values()],
    };
  });
  return {
    id: run.id,
    askedBy: run.askedBy,
    customerId: run.customerId,
    params: run.params,
    createdAt: run.createdAt.toISOString(),
    analysisId: run.analysisId,
    state: run.analysisId === null ? 'answered' : (analysis?.state ?? 'unavailable'),
    error: analysis?.error ?? null,
    candidates: { given: run.candidates.given.length, counted: run.candidates.counted },
    top,
    excluded: listOf(answer, 'excluded'),
    costUsd: analysis?.costUsd ?? null,
    durationMs: analysis?.durationMs ?? null,
  };
}

let _service: ImprovementSuggestionService | undefined;

export function registerImprovementSuggestionService(service: ImprovementSuggestionService): void {
  _service = service;
}

export function getImprovementSuggestionService(): ImprovementSuggestionService {
  if (!_service) {
    throw new Error('ImprovementSuggestionService not wired. Call wireApiPorts() first.');
  }
  return _service;
}

export function resetImprovementSuggestionService(): void {
  _service = undefined;
}
