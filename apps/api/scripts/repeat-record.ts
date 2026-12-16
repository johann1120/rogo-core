// The pure half of `repeat:test --record` (_plans/design-review-rework/verified-review-cycle.md,
// 0.4): what a recorded activity record is re-run with, what "the same input" means and how it is
// hashed, what counts as a model run, and how review answers are compared run against run.
//
// Nothing here reads a database, a worktree or the clock; `repeatability.ts` (the parent),
// `repeat-record-sandbox.ts` (the rewound database and the git sandbox) and
// `repeat-record-child.ts` (one execution) do, and hand their facts in.

import { readReviewerVerdict, type UpstreamRef } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { parsePhaseStepId, parseStepKey } from '../src/change-requests/core/deliverables/layout.js';
import type {
  CorrectionDelivery,
  DesignCorrectionExecution,
} from '../src/change-requests/core/domain/design-correction.js';
import type { ExecuteActivityInput } from '../src/change-requests/core/domain/inputs.js';
import type { FailedEntry } from '../src/change-requests/core/review-protocol/failed-list.js';
import { canonicalJson, sha256 } from '../src/shared/core/domain/content-digest.js';

// ── the recorded record → the input it is re-run with ──────────────────────

// The columns of `change_requests.activity_records` the re-run is built from.
export interface RecordedRecord {
  id: string;
  changeRequestId: string;
  activityType: string;
  phaseId: string | null;
  attemptNumber: number;
  inputData: unknown;
  trigger: unknown;
  headAtStart: string | null;
}

export type Rebuilt<T> = { ok: true; value: T } | { ok: false; reasons: string[] };

// The workflow step id a record ran under: its step key's step part, the activity type the
// executor appended (`activityStepId`) taken off, and for a phase step the phase prefix
// (`phaseStepId`) too — `runStepId` puts both back, so the re-run lands in the same folder.
export function workflowStepIdOf(
  stepKey: string,
  activityType: string,
  phaseId: string | null,
): string | null {
  const parsed = parseStepKey(stepKey);
  if (parsed === null) return null;
  const suffix = `--${activityType}`;
  if (!parsed.stepId.endsWith(suffix)) return null;
  const physical = parsed.stepId.slice(0, -suffix.length);
  if (phaseId === null) return physical;
  return parsePhaseStepId(physical)?.stepId ?? null;
}

// The `ExecuteActivityInput` the record was executed with, rebuilt from what the executor wrote on
// it (`inputData`, `trigger`). Refused — never approximated — when the record holds something the
// re-run cannot hand back: a panel seat, the person's answers to an ask, a budget continuation, or
// the gate's accumulated comments (only their count is recorded).
// What a record holds that the re-run cannot hand back, each as the reason it is refused.
function unreplayable(
  record: RecordedRecord,
  input: Record<string, unknown>,
  trigger: Record<string, unknown>,
): string[] {
  const reasons: string[] = [];
  if (record.headAtStart === null) reasons.push('the record has no head_at_start');
  if (input['activityType'] !== undefined && input['activityType'] !== record.activityType)
    reasons.push("inputData.activityType differs from the record's activity_type");
  const held: [string, string][] = [
    ['panel', 'the record ran on a panel seat (inputData.panel) — not replayable here'],
    ['answerTo', "the record resumed with a person's answers (inputData.answerTo)"],
    [
      'budgetContinuationOwner',
      'the record continued a budget-exhausted run (inputData.budgetContinuationOwner)',
    ],
  ];
  // eslint-disable-next-line security/detect-object-injection -- keys from the module's own lists
  for (const [key, reason] of held) if (input[key] !== undefined) reasons.push(reason);
  const priorComments = trigger['priorCommentCount'];
  if (typeof priorComments === 'number' && priorComments > 0)
    reasons.push(
      `the record was handed ${String(priorComments)} gate comment(s), and only their count is recorded`,
    );
  return reasons;
}

// The workflow step and cycle the record's step key names, or why it names none.
function stepOf(
  record: RecordedRecord,
  stepKey: unknown,
): Rebuilt<{ stepId: string; cycle: number }> {
  if (typeof stepKey !== 'string')
    return { ok: false, reasons: ['the record has no inputData.stepKey'] };
  const parsed = parseStepKey(stepKey);
  const stepId = workflowStepIdOf(stepKey, record.activityType, record.phaseId);
  if (parsed === null || stepId === null)
    return {
      ok: false,
      reasons: [`the step key ${stepKey} does not name a workflow step of ${record.activityType}`],
    };
  return { ok: true, value: { stepId, cycle: parsed.cycle } };
}

// What the workflow handed the record beyond its step: the failed list, the reviewed deliveries,
// its upstream by id and a design correction, each only when the record carries it.
function carriedOf(input: Record<string, unknown>): Partial<ExecuteActivityInput> {
  const failedList = Array.isArray(input['failedList'])
    ? (input['failedList'] as FailedEntry[])
    : [];
  return {
    ...(failedList.length > 0 && { failedList }),
    ...(input['designCorrection'] !== undefined && {
      designCorrection: input['designCorrection'] as DesignCorrectionExecution,
    }),
    ...(Array.isArray(input['reviewedDeliveries']) && {
      reviewedDeliveries: input['reviewedDeliveries'] as CorrectionDelivery[],
    }),
    ...(Array.isArray(input['upstream']) && { upstream: input['upstream'] as UpstreamRef[] }),
    ...(isRecord(input['reviewed']) && { reviewed: input['reviewed'] as UpstreamRef }),
  };
}

// The `ExecuteActivityInput` the record was executed with, rebuilt from what the executor wrote on
// it (`inputData`, `trigger`). Refused — never approximated — when the record holds something the
// re-run cannot hand back: a panel seat, the person's answers to an ask, a budget continuation, or
// the gate's accumulated comments (only their count is recorded).
export function recordedExecutionInput(
  record: RecordedRecord,
  correlationId: string,
): Rebuilt<ExecuteActivityInput> {
  const input = isRecord(record.inputData) ? record.inputData : {};
  const trigger = isRecord(record.trigger) ? record.trigger : {};
  const step = stepOf(record, input['stepKey']);
  const reasons = [...(step.ok ? [] : step.reasons), ...unreplayable(record, input, trigger)];
  if (reasons.length > 0 || !step.ok) return { ok: false, reasons };
  return {
    ok: true,
    value: {
      correlationId,
      activityType: record.activityType,
      changeRequestId: record.changeRequestId,
      ...(record.phaseId !== null && { phaseId: record.phaseId }),
      stepId: step.value.stepId,
      cycle: step.value.cycle,
      // The same record id: the rewound database holds no row of it, and every id the context
      // carries (the record's own, the seat's) is then the one the round had.
      recordId: record.id,
      attempt: 1,
      parameters: isRecord(input['parameters']) ? input['parameters'] : {},
      ...carriedOf(input),
    },
  };
}

// ── what counts as a measurement ───────────────────────────────────────────

// The agent configuration a run resolved to, as far as a stand-in check needs it.
export interface RunAgent {
  harness: string | null;
  mode: string | null;
  model: string | null;
}

// The process switches that put a recording, a script or injected faults where a model would be.
export const STAND_IN_SWITCHES = [
  'AGENT_SESSION_REPLAY',
  'AGENT_SESSION_SCRIPTED',
  'CLAUDE_RUN_REPLAY_DIR',
  'PORT_FAULT_INJECTION',
] as const;

// Why a run on this agent, in this process, is no model's answer — or null when it is one. The
// Null agent (harness `none`, no mode, no model), any mode but `headless` (a person would answer),
// and a replayed, scripted or fault-injected process are all refused as a measurement.
export function standInReason(
  agent: RunAgent,
  environment: Readonly<Record<string, string | undefined>>,
): string | null {
  if (agent.harness === null || agent.harness === 'none')
    return `the agent runs no model (harness ${String(agent.harness)}) — the Null agent is no measurement`;
  if (agent.mode !== 'headless')
    return `the agent runs ${String(agent.mode)}, not headless — a person or a stand-in would answer`;
  if (agent.model === null || agent.model.trim() === '') return 'the agent names no model';
  for (const key of STAND_IN_SWITCHES) {
    // eslint-disable-next-line security/detect-object-injection -- keys from the module's own lists
    const value = environment[key];
    if (value !== undefined && value !== '' && value !== 'false' && value !== '0')
      return `${key} is set — the run would replay or script its answers`;
  }
  return null;
}

// ── the input fingerprint ──────────────────────────────────────────────────

// Everything one execution is handed, each part digested on its own so a mismatch names what moved:
// the system prompt and the user message as sent, the rest of the gathered context, the agent
// configuration, the worktree, the CR's state projection and frozen settings, and the executor's
// input (failed list, parameters, reviewed deliveries). The input hash is the digest of the parts.
export interface InputFingerprint {
  hash: string;
  components: Record<string, string>;
}

export function fingerprintOf(components: Record<string, string>): InputFingerprint {
  return { hash: sha256(canonicalJson(components)), components };
}

export function digestOf(value: unknown): string {
  return sha256(canonicalJson(plainData(value)));
}

// The context fields that differ between two executions of the same input by construction — the
// correlation id minted per run, the runtime handles — and never reach the model as content.
const VOLATILE_CONTEXT_KEYS = new Set([
  'correlationId',
  'signal',
  'deadlineAt',
  'agentSessionId',
  'onEvent',
]);

// `sandboxRoot`: the folder this measurement's clone and worktree live under, written as
// `<sandbox>` wherever the context names it — so the hash says the same for the same round in
// every measurement, not only across one measurement's repetitions.
export function contextDigestOf(context: Record<string, unknown>, sandboxRoot?: string): string {
  const kept = Object.fromEntries(
    Object.entries(context).filter(([key]) => !VOLATILE_CONTEXT_KEYS.has(key)),
  );
  const text = canonicalJson(plainData(kept));
  return sha256(
    sandboxRoot === undefined || sandboxRoot === ''
      ? text
      : text.replaceAll(sandboxRoot, '<sandbox>'),
  );
}

// The executor input minus its correlation id (minted per run).
export function inputDigestOf(input: ExecuteActivityInput): string {
  return digestOf(
    Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'correlationId')),
  );
}

// By UTF-16 code unit, never by locale: a digest must not depend on the machine.
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

// A value reduced to JSON-able data: functions dropped, Maps as objects, Sets as arrays, a class
// instance that is no plain data by its name, a cycle marked. `canonicalJson` then orders it.
export function plainData(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item: unknown) => plainData(item, seen) ?? null);
    if (value instanceof Map)
      return Object.fromEntries(
        [...value.entries()].map(([key, item]) => [String(key), plainData(item, seen)]),
      );
    if (value instanceof Set) return [...value].map((item: unknown) => plainData(item, seen));
    return plainObject(value, seen);
  } finally {
    seen.delete(value);
  }
}

// A plain object's members as data; any other class instance by its name.
function plainObject(value: object, seen: WeakSet<object>): unknown {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    const name = (value as { constructor?: { name?: string } }).constructor?.name ?? 'object';
    return `[${name}]`;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, plainData(item, seen)]),
  );
}

// The components that moved between an expected fingerprint and an actual one; empty when the
// hashes agree.
export function movedComponents(expected: InputFingerprint, actual: InputFingerprint): string[] {
  if (expected.hash === actual.hash) return [];
  const names = new Set([...Object.keys(expected.components), ...Object.keys(actual.components)]);
  return (
    [...names]
      // eslint-disable-next-line security/detect-object-injection -- keys from the module's own lists
      .filter((name) => expected.components[name] !== actual.components[name])
      .toSorted(byCodeUnit)
  );
}

// A repetition is refused unless its input hash is the expected one: a run on another input is
// not a repetition of this one.
export function inputRefusal(expected: InputFingerprint, actual: InputFingerprint): string | null {
  const moved = movedComponents(expected, actual);
  if (moved.length === 0) return null;
  return (
    `input hash ${actual.hash.slice(0, 16)} is not the expected ${expected.hash.slice(0, 16)} ` +
    `(moved: ${moved.join(', ')})`
  );
}

// ── the rebuilt input against the recorded round ───────────────────────────

// Bytes per named section of the user message, and the two totals — the shape the executor
// records on the session (`agent_sessions.metadata.promptBytes`). The output schema is measured
// by the harness after the prompt is built and is not compared.
export interface PromptBytesRecord {
  userMessage?: number;
  systemPrompt?: number;
  sections?: Record<string, number>;
}

export interface RecordedRound {
  headAtStart: string | null;
  inputData: unknown;
  caps: unknown;
  // The session the round's agent ran (null: none recorded).
  session: {
    promptHash: string | null;
    templateSha: string | null;
    promptBytes: PromptBytesRecord | null;
  } | null;
}

export interface RebuiltRound {
  headAtStart: string | null;
  inputData: unknown;
  caps: unknown;
  promptHash: string;
  templateSha: string;
  promptBytes: PromptBytesRecord;
}

export interface FidelityCheck {
  name: string;
  ok: boolean;
  recorded: unknown;
  rebuilt: unknown;
  // For a structured fact that differs: the paths inside it that differ.
  differs?: string[];
}

// The paths at which two JSON-like values differ (`a.b[2].c`), at most `limit` of them.
export function differingPaths(a: unknown, b: unknown, limit = 20, at = ''): string[] {
  if (canonicalJson(a ?? null) === canonicalJson(b ?? null)) return [];
  const arrays = Array.isArray(a) && Array.isArray(b);
  if (!arrays && !(isRecord(a) && isRecord(b))) return [at === '' ? '(root)' : at];
  const left = new Map(Object.entries(a as object));
  const right = new Map(Object.entries(b as object));
  const keys = [...new Set([...left.keys(), ...right.keys()])];
  if (!arrays) keys.sort(byCodeUnit);
  const out: string[] = [];
  for (const key of keys) {
    out.push(
      ...differingPaths(
        left.get(key),
        right.get(key),
        limit - out.length,
        childPath(at, key, arrays),
      ),
    );
    if (out.length >= limit) break;
  }
  return out;
}

function childPath(at: string, key: string, index: boolean): string {
  if (index) return `${at}[${key}]`;
  return at === '' ? key : `${at}.${key}`;
}

// Each fact the round recorded about its input, against the same fact of the rebuilt input. A
// fact the round never recorded is not checked (and is listed as such by the caller).
export function fidelityChecks(recorded: RecordedRound, rebuilt: RebuiltRound): FidelityCheck[] {
  const checks: FidelityCheck[] = [
    check('head', recorded.headAtStart, rebuilt.headAtStart),
    check('inputData', plainData(recorded.inputData), plainData(rebuilt.inputData)),
  ];
  // The caps the run was held to; `budget` is what it spent against them, an outcome.
  if (recorded.caps !== null && recorded.caps !== undefined && rebuilt.caps !== null)
    checks.push(check('caps', capsLimits(recorded.caps), capsLimits(rebuilt.caps)));
  const session = recorded.session;
  if (session === null) return checks;
  if (session.promptHash !== null)
    checks.push(check('systemPrompt.hash', session.promptHash, rebuilt.promptHash));
  if (session.templateSha !== null)
    checks.push(check('template', session.templateSha, rebuilt.templateSha));
  if (session.promptBytes !== null)
    checks.push(...promptByteChecks(session.promptBytes, rebuilt.promptBytes));
  return checks;
}

// The bytes of the system prompt, the user message and each of its sections.
function promptByteChecks(bytes: PromptBytesRecord, rebuilt: PromptBytesRecord): FidelityCheck[] {
  const checks: FidelityCheck[] = [];
  if (bytes.systemPrompt !== undefined)
    checks.push(check('systemPrompt.bytes', bytes.systemPrompt, rebuilt.systemPrompt));
  if (bytes.userMessage !== undefined)
    checks.push(check('userMessage.bytes', bytes.userMessage, rebuilt.userMessage));
  const recordedSections = new Map(Object.entries(bytes.sections ?? {}));
  const rebuiltSections = new Map(Object.entries(rebuilt.sections ?? {}));
  const names = [...new Set([...recordedSections.keys(), ...rebuiltSections.keys()])];
  for (const name of names.toSorted(byCodeUnit)) {
    checks.push(
      check(
        `section:${name}`,
        recordedSections.get(name) ?? null,
        rebuiltSections.get(name) ?? null,
      ),
    );
  }
  return checks;
}

function capsLimits(caps: unknown): unknown {
  if (!isRecord(caps)) return plainData(caps);
  return plainData(Object.fromEntries(Object.entries(caps).filter(([key]) => key !== 'budget')));
}

function check(name: string, recorded: unknown, rebuilt: unknown): FidelityCheck {
  const ok = canonicalJson(recorded ?? null) === canonicalJson(rebuilt ?? null);
  const structured = typeof recorded === 'object' && recorded !== null;
  return {
    name,
    ok,
    recorded: recorded ?? null,
    rebuilt: rebuilt ?? null,
    ...(!ok && structured && { differs: differingPaths(recorded, rebuilt) }),
  };
}

// The failed checks the operator did not accept by name — what refuses the measurement.
export function unacceptedDrift(
  checks: readonly FidelityCheck[],
  accepted: readonly string[],
): FidelityCheck[] {
  const allowed = new Set(accepted);
  return checks.filter(
    (c) =>
      !c.ok && !allowed.has(c.name) && !(c.name.startsWith('section:') && allowed.has('sections')),
  );
}

// ── review answers, run against run ────────────────────────────────────────

// What one review run answered: its verdict, the gate's decision, and each obligation's assessment
// from every `upstreamConformance` row (the list the gate stamped, else the payload's) — every part
// read through the contract reader, in either layout.
export interface ReviewReading {
  verdict: string | null;
  decision: string | null;
  obligations: Map<string, string>;
}

export function reviewReadingOf(outputData: unknown): ReviewReading | null {
  if (!isRecord(outputData)) return null;
  const read = readReviewerVerdict(outputData);
  // The stored payload's verdict, else the verdict copy's (a legacy record's `structuredVerdict`).
  const verdict =
    verdictIn(read.read.payloads.stored) ?? verdictIn(read.read.payloads.verdictOnly) ?? null;
  const { decision } = read;
  // The rows the gate stamped, else the payload's: the reader's own fallback.
  const obligations = obligationsOf(read.attestations.upstreamConformance);
  if (verdict === null && decision === null && obligations.size === 0) return null;
  return { verdict, decision, obligations };
}

// Each obligation's assessment. An obligation id answered twice (two producers' ledgers share it)
// is told apart by its producer, so neither answer hides the other.
function obligationsOf(rows: readonly unknown[]): Map<string, string> {
  const answered = rows.flatMap((row) => {
    if (!isRecord(row)) return [];
    const id = stringOrNull(row['obligationId']);
    return id === null ? [] : [{ id, row }];
  });
  const seen = new Map<string, number>();
  for (const { id } of answered) seen.set(id, (seen.get(id) ?? 0) + 1);
  const obligations = new Map<string, string>();
  for (const { id, row } of answered) {
    const producer = stringOrNull(row['activityType']) ?? '?';
    const key = (seen.get(id) ?? 0) > 1 ? `${producer}/${id}` : id;
    obligations.set(key, stringOrNull(row['assessment']) ?? 'unassessed');
  }
  return obligations;
}

function verdictIn(payload: unknown): string | null {
  return isRecord(payload) ? stringOrNull(payload['verdict']) : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export interface Agreement {
  // The value most runs gave (ties: the first in sort order), how many gave it, of how many.
  modal: string;
  agreeing: number;
  runs: number;
  distribution: Record<string, number>;
}

// A run that gave no reading at all counts as `missing`; so does a run whose reading lacks the
// obligation — absence is an answer that differs from every assessment.
export function agreementOf(values: readonly string[]): Agreement {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const ranked = [...counts.entries()].toSorted((a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0]));
  const [modal, agreeing] = ranked[0] ?? ['missing', 0];
  return {
    modal,
    agreeing,
    runs: values.length,
    distribution: Object.fromEntries(ranked),
  };
}

export interface ObligationAgreement extends Agreement {
  obligationId: string;
  // What the recorded round answered, when it is known.
  recorded: string | null;
}

export interface ReviewAgreement {
  verdict: Agreement & { recorded: string | null };
  decision: Agreement & { recorded: string | null };
  obligations: ObligationAgreement[];
  // Obligations every run assessed the same way, of all obligations seen.
  unanimousObligations: number;
}

export function reviewAgreementOf(
  readings: readonly (ReviewReading | null)[],
  recorded: ReviewReading | null,
): ReviewAgreement {
  const ids = new Set<string>(recorded?.obligations.keys());
  for (const reading of readings) for (const id of reading?.obligations.keys() ?? []) ids.add(id);
  const obligations = [...ids].toSorted(byCodeUnit).map(
    (obligationId): ObligationAgreement => ({
      obligationId,
      recorded: recorded?.obligations.get(obligationId) ?? null,
      ...agreementOf(readings.map((r) => r?.obligations.get(obligationId) ?? 'missing')),
    }),
  );
  return {
    verdict: {
      ...agreementOf(readings.map((r) => r?.verdict ?? 'missing')),
      recorded: recorded?.verdict ?? null,
    },
    decision: {
      ...agreementOf(readings.map((r) => r?.decision ?? 'missing')),
      recorded: recorded?.decision ?? null,
    },
    obligations,
    unanimousObligations: obligations.filter((o) => o.agreeing === o.runs).length,
  };
}

// `agreeing/runs` — the per-obligation figure the plan asks for.
export function figure(agreement: Pick<Agreement, 'agreeing' | 'runs'>): string {
  return `${String(agreement.agreeing)}/${String(agreement.runs)}`;
}
