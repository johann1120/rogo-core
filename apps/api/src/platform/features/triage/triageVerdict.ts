// K1 — the triage VERDICT. Two layers, one read-only output:
//   1. a DETERMINISTIC heuristic verdict derived purely from the typed evidence
//      bundle — always available, no credential, the credential-free gate's
//      source of truth; and
//   2. an OPT-IN LLM enrichment (TRIAGE_LLM) that reasons across the same bundle
//      and may refine severity/component/remediation. On off/failure the
//      heuristic stands — the LLM never gates a verdict, and NEVER acts (it gets
//      the bundle as text, no tools): triage is read-only. Acting is K2 (deferred).

import { env } from '../../../env.js';
import { getLogger } from '../../../logger.js';
import { getTextCompletion } from '../../../models/core/ports/TextCompletion.port.js';

import type { TriageEvidence } from './triageEvidence.js';

export type TriageSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface TriageVerdict {
  severity: TriageSeverity;
  // The component most likely at fault — drawn from a fixed vocabulary so a
  // downstream router (K2, deferred) can key off it.
  suspectedComponent: string;
  summary: string;
  // ADVICE ONLY. Triage is read-only; this is what a human/operator might do,
  // never an action this agent takes.
  suggestedRemediation: string;
  confidence: 'high' | 'medium' | 'low';
  // The cited facts / reasoning chain behind the verdict.
  evidence: string[];
  source: 'heuristic' | 'llm';
}

// Which invariant maps to which suspected component — a proven violation is the
// highest-signal evidence there is, so it drives the verdict.
function componentForInvariant(invariant: string): string {
  switch (invariant) {
    case 'status-parity':
    case 'terminal-parity': {
      return 'snapshot read model';
    }
    case 'legal-transition':
    case 'transition-continuity': {
      return 'workflow state machine';
    }
    case 'single-terminal-event': {
      return 'workflow (terminal emission)';
    }
    case 'blocked-has-blocker': {
      return 'human-loop / blocker tracking';
    }
    case 'phase-count-bound': {
      return 'phase orchestration';
    }
    default: {
      return 'workflow';
    }
  }
}

// 1. Invariant violations — a proven bug → high.
function invariantVerdict(evidence: TriageEvidence): TriageVerdict | null {
  if (evidence.invariants.ok) return null;
  const violations = evidence.invariants.violations;
  const first = violations[0];
  return {
    severity: 'high',
    suspectedComponent: componentForInvariant(first?.invariant ?? 'unknown'),
    summary: `${String(violations.length)} invariant violation(s) on CR ${evidence.crId}.`,
    suggestedRemediation:
      'Inspect the diverging event log vs read model for the named invariant; reconcile at the source, do not paper over.',
    confidence: 'high',
    evidence: violations.map((v) => `invariant[${v.invariant}]: ${v.message}`),
    source: 'heuristic',
  };
}

// 2. Stuck CR — silent past the staleness budget while non-terminal/non-parked.
function stuckVerdict(evidence: TriageEvidence): TriageVerdict | null {
  if (!evidence.staleness.stale) return null;
  const staleness = String(evidence.staleness.stalenessMs ?? 0);
  const cites = [
    `staleness: ${staleness}ms (status=${evidence.snapshot.status ?? '?'}, lastEventAt=${evidence.eventLog.lastEventAt ?? '?'})`,
    `checkpoint: generation=${String(evidence.workflow.generation)} seq=${String(evidence.workflow.seq)} at=${evidence.workflow.updatedAt}`,
  ];
  return {
    severity: 'high',
    suspectedComponent: 'temporal-workflow',
    summary: `CR ${evidence.crId} is stuck — no event for ${staleness}ms while status=${evidence.snapshot.status ?? '?'}.`,
    suggestedRemediation:
      'Likely a wedged workflow, dead worker, or a signal that never arrived. Candidate for a re-drive/worker-restart via the Operator (K2, deferred) — verify with `pnpm diagnose`.',
    confidence: 'medium',
    evidence: cites,
    source: 'heuristic',
  };
}

// 3. Error logs across the CR's correlationIds (read models otherwise consistent).
function errorLogVerdict(evidence: TriageEvidence): TriageVerdict | null {
  if (!evidence.logs.available || evidence.logs.errorLineCount === 0) return null;
  const cites = [
    `logs: ${String(evidence.logs.errorLineCount)} error line(s) across ${String(evidence.logs.correlationIds.length)} correlationId(s)`,
    ...evidence.logs.sampleErrors.slice(0, 5).map((line) => `  ${line}`),
  ];
  return {
    severity: 'medium',
    suspectedComponent: 'unknown (see error logs)',
    summary: `CR ${evidence.crId} logged ${String(evidence.logs.errorLineCount)} error(s) but its read models are internally consistent.`,
    suggestedRemediation:
      'Trace the error lines by correlationId (`pnpm logs corr <id>`); they may be transient/retried. No invariant is broken.',
    confidence: 'medium',
    evidence: cites,
    source: 'heuristic',
  };
}

// 5. Healthy — reached only when every branch above declined.
function healthyVerdict(evidence: TriageEvidence): TriageVerdict {
  const logsCite = evidence.logs.available
    ? `${String(evidence.logs.errorLineCount)} errors`
    : 'unavailable';
  return {
    severity: 'info',
    suspectedComponent: 'none',
    summary: `CR ${evidence.crId} shows no anomalies across the evidence spines.`,
    suggestedRemediation: 'No action needed.',
    confidence: evidence.logs.available ? 'high' : 'medium',
    evidence: [`invariants: clean; staleness: fresh; logs: ${logsCite}`],
    source: 'heuristic',
  };
}

/**
 * Derive the deterministic verdict from the evidence, most-dangerous signal
 * first: invariant violations (proven correctness bugs) → stuck/stale CR → error
 * logs → read-model/workflow divergence → healthy. Never throws, never acts. The
 * `??` chain returns the first branch that fires (healthyVerdict never declines).
 */
export function deriveHeuristicVerdict(evidence: TriageEvidence): TriageVerdict {
  return (
    invariantVerdict(evidence) ??
    stuckVerdict(evidence) ??
    errorLogVerdict(evidence) ??
    healthyVerdict(evidence)
  );
}

const LLM_PROMPT = `You are an on-call triage engineer for an autonomous software-delivery platform.
You are given a TYPED EVIDENCE BUNDLE for one change request (CR) gathered across the event log, the Temporal workflow, Loki logs, and the read models, plus a deterministic HEURISTIC verdict.
Reason across the evidence and return a REFINED verdict. You are READ-ONLY: never propose an action you would take, only advice a human could act on.
Reply with ONLY a JSON object:
{"severity":"critical|high|medium|low|info","suspectedComponent":"<short>","summary":"<one or two sentences>","suggestedRemediation":"<advice>","confidence":"high|medium|low","evidence":["<cited fact>", ...]}
Prefer the heuristic when the evidence is thin; only diverge from it when the evidence clearly warrants it.`;

/**
 * The final verdict: the heuristic, optionally refined by the LLM. When
 * TRIAGE_LLM is off the heuristic is returned as-is (the completion port is
 * never touched). When on and it succeeds, the LLM verdict is returned
 * (source:'llm'); on any failure the heuristic stands (logged, never thrown) —
 * the LLM never gates.
 */
export async function renderTriageVerdict(evidence: TriageEvidence): Promise<TriageVerdict> {
  const heuristic = deriveHeuristicVerdict(evidence);
  if (!env.TRIAGE_LLM) return heuristic;

  try {
    // Read-only by construction: the port's adapter disallows every action
    // tool, and the bundle is handed over as text. env.TRIAGE_LLM already
    // guarantees ANTHROPIC_API_KEY is set (see env.ts), hence authMode.
    const text = await getTextCompletion().complete(
      `${LLM_PROMPT}\n\nEVIDENCE:\n${JSON.stringify(evidence, null, 2)}\n\nHEURISTIC:\n${JSON.stringify(
        heuristic,
        null,
        2,
      )}`,
      { model: env.TRIAGE_MODEL, authMode: 'api_key' },
    );
    const parsed = parseVerdict(text);
    return parsed ?? heuristic;
  } catch (error) {
    getLogger().warn(
      { error: error instanceof Error ? error.message : String(error), crId: evidence.crId },
      'triage.llm.failed',
    );
    return heuristic;
  }
}

const SEVERITIES = new Set<TriageSeverity>(['critical', 'high', 'medium', 'low', 'info']);
const CONFIDENCES = new Set(['high', 'medium', 'low']);

// Exported for unit testing — the LLM's raw text is untrusted, so this parse +
// validate step is where a malformed verdict is rejected (→ null → heuristic stands).
export function parseVerdict(text: string): TriageVerdict | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const p = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    const severity = p['severity'];
    const confidence = p['confidence'];
    if (typeof severity !== 'string' || !SEVERITIES.has(severity as TriageSeverity)) return null;
    return {
      severity: severity as TriageSeverity,
      suspectedComponent:
        typeof p['suspectedComponent'] === 'string' ? p['suspectedComponent'] : 'unknown',
      summary: typeof p['summary'] === 'string' ? p['summary'] : '',
      suggestedRemediation:
        typeof p['suggestedRemediation'] === 'string' ? p['suggestedRemediation'] : '',
      confidence:
        typeof confidence === 'string' && CONFIDENCES.has(confidence)
          ? (confidence as TriageVerdict['confidence'])
          : 'low',
      evidence: Array.isArray(p['evidence'])
        ? p['evidence'].filter((e): e is string => typeof e === 'string')
        : [],
      source: 'llm',
    };
  } catch {
    return null;
  }
}
