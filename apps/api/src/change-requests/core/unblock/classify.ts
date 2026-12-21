// What holds a change request, as `unblock_cr`'s table reads it (_plans/dispatcher-keeps-work-moving.md
// 3.2): classified in code from the in-flight attention rules' cause (`pipeline/in-flight/rules/`),
// the park's own cause (an interrupted run), and the failure's fingerprint (its typed class, its
// cause chain). Pure.
//
// Not `unblock_cr`'s, ever: a person's turn (a ticket, a step-in), a pause (a person's, or the
// Dispatcher's — `next_to_run`'s), a draft, a closed or running change request.
//
// The fingerprint names the failure, not the attempt: its typed class and its innermost message
// with the numbers, ids and hashes taken out, so the same failure on the next attempt has the same
// fingerprint and a different one does not (3.5, 3.9).

import type { Attention } from '@rogo/api-schemas';
import { collapseWhitespace, truncate } from '@rogo/api-schemas/primitives';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import type { UnblockClass, UnblockFacts } from '../ports/Unblock.port.js';

export interface Classification {
  readonly class: UnblockClass;
  readonly source: 'rule' | 'park' | 'failure';
  readonly cause: Attention['kind'];
  readonly fingerprint: string;
  // `<level>:<phaseId|cr>:<stepIndex>` — as the Dispatcher's rule 3 counted a step.
  readonly stepKey: string;
  // The stuck spell: `park:<eventId>`, or `<cause>:<since>` for a cause with no park.
  readonly spell: string;
  // When it got stuck: the grace period runs from here.
  readonly since: Date;
}

export interface NotMine {
  readonly notMine: string;
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

// The causes that are a person's turn or someone else's service.
const NOT_MINE = new Map<Attention['kind'], string>([
  ['ticket_review', "it waits for a person's review"],
  ['ticket_task', 'it waits for a person to do their part'],
  ['ticket_session', 'it waits for a person in a hosted session'],
  ['ticket_editor', 'it waits for a person in their own editor'],
  ['ticket_ask', "it waits for a person to answer the agent's question"],
  ['stepped_in', 'a person stepped into its session'],
  ['stepped_in_long', 'a person stepped into its session'],
  ['paused_long', "it is paused — a person's pause, or the Dispatcher's (next_to_run's)"],
  ['draft_ready', "it is a draft: starting it is next_to_run's"],
  ['after_ended', "it is a draft: starting it is next_to_run's"],
  ['owner_hold', 'the product owner put it on hold: they resume it from the site'],
]);

// The provider error classes that mean the provider or subscription is down, not a hiccup: a
// plan used up, a login refused.
const DOWN_DETAILS = new Set(['exhausted', 'auth']);
const PROVIDER_SOURCES = new Set(['provider_unavailable', 'provider_error']);

// The step, as a resume of it is counted: `<level>:<phase|cr>:<stepIndex>`.
export function stepKeyOf(phaseId: string | null, step: number | string): string {
  const level = phaseId === null ? 'cr' : 'phase';
  return `${level}:${phaseId ?? 'cr'}:${String(step)}`;
}

// A message with what changes between attempts taken out: ids, hashes, numbers, times.
export function normalizedMessage(text: string): string {
  const cut = truncate(text, 2000)
    .toLowerCase()
    .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
    .replaceAll(/\b[0-9a-f]{7,}\b/g, '<hash>')
    .replaceAll(/\d+/g, '#');
  return collapseWhitespace(cut);
}

function fingerprintOf(facts: UnblockFacts, klass: UnblockClass): string {
  const failure = facts.failure;
  const text =
    failure?.causeChain.at(-1) ?? failure?.message ?? facts.park?.reason ?? facts.attention?.kind;
  const digest = shortDigest(normalizedMessage(text ?? ''), 12);
  const typed = failure?.failureClass;
  const head =
    typed === null || typed === undefined ? klass : `${typed.kind}/${typed.source}/${typed.detail}`;
  return `${head}:${digest}`;
}

function stepKey(facts: UnblockFacts): string {
  const park = facts.park;
  if (park?.stepIndex !== null && park?.stepIndex !== undefined) {
    return stepKeyOf(park.phaseId, park.stepIndex);
  }
  const { step } = facts;
  return stepKeyOf(step.phaseId, step.stepIndex ?? step.activityType ?? '?');
}

// A failed step's class, from its typed failure and its provider's state.
function failedClass(facts: UnblockFacts): { class: UnblockClass; source: 'park' | 'failure' } {
  if (facts.park?.cause === 'interrupted') return { class: 'interrupted', source: 'park' };
  const typed = facts.failure?.failureClass ?? null;
  if (typed === null) return { class: 'unknown', source: 'failure' };
  if (PROVIDER_SOURCES.has(typed.source)) {
    const down =
      DOWN_DETAILS.has(typed.detail) ||
      facts.provider.cooling !== null ||
      facts.provider.degraded !== null;
    if (down) return { class: 'provider_down', source: 'failure' };
  }
  if (typed.kind === 'infrastructure') return { class: 'transient', source: 'failure' };
  if (typed.source === 'submit_rejected') return { class: 'submit_rejected', source: 'failure' };
  return { class: 'unknown', source: 'failure' };
}

function classOf(
  facts: UnblockFacts,
  kind: Attention['kind'],
): { class: UnblockClass; source: 'rule' | 'park' | 'failure' } | null {
  switch (kind) {
    case 'cannot_replay': {
      return { class: 'cannot_replay', source: 'rule' };
    }
    case 'gate_parked': {
      return { class: 'gate_exhausted', source: 'rule' };
    }
    case 'session_capped': {
      return { class: 'session_capped', source: 'rule' };
    }
    case 'base_conflict': {
      return { class: 'base_conflict', source: 'rule' };
    }
    case 'quiet': {
      return { class: 'quiet', source: 'rule' };
    }
    case 'not_picked_up': {
      return { class: 'not_picked_up', source: 'rule' };
    }
    case 'step_failed': {
      return failedClass(facts);
    }
    default: {
      return null;
    }
  }
}

export function classify(facts: UnblockFacts): Classification | NotMine {
  const { status, attention } = facts;
  if (TERMINAL.has(status)) return { notMine: `it is ${status}` };
  if (status === 'draft') return { notMine: "it is a draft: starting it is next_to_run's" };
  if (status === 'paused') {
    return { notMine: "it is paused — a person's pause, or the Dispatcher's (next_to_run's)" };
  }
  if (facts.steppedIn) return { notMine: 'a person stepped into its session' };
  // The park's own cause before any fingerprint (_plans/next-actions.md 4.3): a person's park is
  // a person's turn (CR-21's not-converging gate: revise again, override or redo).
  if (status === 'blocked' && facts.park?.ownCause?.kind === 'person')
    return { notMine: `it waits on a person (${facts.park.ownCause.code})` };
  if (attention === null) return { notMine: 'nothing holds it: it runs' };
  const theirs = NOT_MINE.get(attention.kind);
  if (theirs !== undefined) return { notMine: theirs };
  // An interrupted park is the Dispatcher's whatever rule named it (01-session-resume, Decision 8).
  const found =
    status === 'blocked' && facts.park?.cause === 'interrupted'
      ? { class: 'interrupted' as const, source: 'park' as const }
      : classOf(facts, attention.kind);
  if (found === null) return { notMine: `nothing for it to do (${attention.kind})` };
  const park = facts.park;
  const since = park?.at ?? attention.since;
  return {
    class: found.class,
    source: found.source,
    cause: attention.kind,
    fingerprint: fingerprintOf(facts, found.class),
    stepKey: stepKey(facts),
    spell:
      park?.eventId !== null && park?.eventId !== undefined
        ? `park:${park.eventId}`
        : `${attention.kind}:${since.toISOString()}`,
    since,
  };
}

export function isNotMine(value: Classification | NotMine): value is NotMine {
  return 'notMine' in value;
}
