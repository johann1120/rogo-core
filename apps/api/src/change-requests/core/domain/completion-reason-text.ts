// A completion park's reason, read back for people. The workflow records it as
// `<conditionId>: <note> (<route>)[; source <kind> <id>, revision <rev>] <recovery>`, joined by
// "; " (`completionFailedEntries`, `completionGateHandoffOf`): ids, route enums and a generic tail
// no person can act on (prod nexus-pipeline CR-6 showed it whole as its banner). This reads that
// exact shape — the recorded text is never reworded — and says the same thing: which condition,
// the note, and what a person does next. Any other reason comes back as it is.
import type { CompletionRoute } from '@rogo/api-schemas';
import { COMPLETION_RECOVERY } from './completion-action-routing.js';

// What a person does next, by route.
const NEXT: Readonly<Record<CompletionRoute, string>> = {
  repair_here: 'Redo the step to finish it.',
  scoped_revise: 'Redo the step to finish it.',
  design_correction: 'Correct the accepted design, then redo the work it affects.',
  person_correction:
    'The agent cannot settle this itself. Settle it, then redo the step that owns it, saying what you decided.',
  environment_recovery: 'Fix the environment, then resume this step.',
  final_fix_design_change:
    'Correct the accepted design, then redo the work it affects; this fix has not been applied.',
  person_acceptance: 'Accept the work as it stands, or redo it.',
};

const RED_BASE_NOTE = 'verification.baseline_failed: ';
const UNKNOWN_NOTE = 'verification.attribution_unknown: ';
const RED_BASE_NEXT =
  'The target branch fails this check itself. Fix it there, update the base of this change request, then resume this step.';
const UNKNOWN_NEXT =
  'Rogo could not tell whose failure this is; the note says which evidence is missing. Read the check’s output, then resume this step to run it again, or redo the step that owns the fix.';

function nextOf(route: CompletionRoute, note: string): string {
  if (route === 'environment_recovery' && note.startsWith(RED_BASE_NOTE)) return RED_BASE_NEXT;
  if (route === 'environment_recovery' && note.startsWith(UNKNOWN_NOTE)) return UNKNOWN_NEXT;
  // eslint-disable-next-line security/detect-object-injection -- a closed CompletionRoute key
  return NEXT[route];
}

const ROUTES = Object.keys(COMPLETION_RECOVERY) as CompletionRoute[];
const escapeRegExp = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// One recorded entry, matched where the last one ended (sticky — a scan from every position is
// cubic on a long note). The note is lazy up to its ` (<route>)`; the tail is one of the known
// recovery sentences, so a note holding "; " cannot split an entry.
const RECOVERIES = Object.values(COMPLETION_RECOVERY)
  .map((text) => escapeRegExp(text))
  .join('|');
// eslint-disable-next-line security/detect-non-literal-regexp -- built from closed constants
const ENTRY = new RegExp(
  String.raw`(?<kind>[a-z][a-z_]*(?:\.[a-z_]+)*)(?::(?<id>[^@\s]+))?@\S+?: (?<note>[\s\S]*?) \((?<route>${ROUTES.join('|')})\)` +
    String.raw`(?:; source \S+ [^;]+?, revision \S+)? (?:${RECOVERIES})`,
  'y',
);

function conditionName(kind: string, id: string | undefined): string {
  if (kind === 'plan.step' && id !== undefined) return `Plan step ${id}`;
  if (kind === 'plan.source') return 'The plan';
  if (kind === 'verification.command' && id !== undefined && /^\d+$/.test(id))
    return `Check ${String(Number(id) + 1)}`;
  const named = kind.replaceAll(/[._]/g, ' ');
  const words = id === undefined ? named : `${named} ${id}`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The reason for people: one line per condition (`Plan step S5 — <note>`), then what to do, once
 * per route. Null when the reason is not wholly the recorded completion shape.
 */
export function readableCompletionReason(reason: string): string | null {
  const text = reason.trim();
  const entries: Record<string, string | undefined>[] = [];
  for (let at = 0; at < text.length; ) {
    if (entries.length > 0) {
      if (!text.startsWith('; ', at)) return null;
      at += 2;
    }
    ENTRY.lastIndex = at;
    const match = ENTRY.exec(text);
    if (match?.groups === undefined) return null;
    entries.push(match.groups);
    at = ENTRY.lastIndex;
  }
  if (entries.length === 0) return null;
  const lines: string[] = [];
  const next: string[] = [];
  for (const groups of entries) {
    const note = groups['note'] ?? '';
    const said = nextOf(groups['route'] as CompletionRoute, note);
    lines.push(`${conditionName(groups['kind'] ?? '', groups['id'])} — ${note}`);
    if (!next.includes(said)) next.push(said);
  }
  return [...lines, ...next].join('\n');
}

/** The reason as a person reads it: the completion shape rewritten, anything else unchanged. */
export function reasonForPeople(reason: string | null): string | null {
  return reason === null ? null : (readableCompletionReason(reason) ?? reason);
}
