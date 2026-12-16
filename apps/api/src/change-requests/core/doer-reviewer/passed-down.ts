// Passed down (design-levels-adoption 8.1): a reviewer's `note_down` — a defect below its level —
// carried into the brief of the level its own level declares as `noteDownTo` (`level.ts`), never
// sent back. Which reviewers' notes reach a doer is read off the declarations alone: every
// reviewer of every level whose `noteDownTo` is the level that doer delivers. The architect's
// reviewers' notes reach the detailed design; the detailed design's and the planner's reach the
// developer. Nothing here branches on an activity type.
//
// A note for a level that did not run on this change request (a triage depth whose table skips it,
// design-levels-adoption 9.2) is not lost: it reaches the level that builds on what that level's
// parent delivered in its place — the level that declares the skipped one its parent and names a
// `parentWhenSkipped`. At `minimal` the architect's reviewers' notes reach the planner.
//
// A note never blocks: the reviewer adapters count only a `must_fix` as blocking, so a note_down
// is never a send-back's finding, never on a failed list, never a must-fix; the review schemas
// refuse a send-back verdict whose only comments are note_downs. Here it is only read and shown.
//
// What is read is each source reviewer's latest accepted verdict — at a gate, the approving one
// the work moved on with — through its contract's own adapter (`ReviewerDeliveryReader`), so a
// review family is read without knowing its payload. PURE: the caller reads the outputs.

import { NOTE_DOWN_COMMENT_KIND } from '@rogo/api-schemas';

import type { ProtocolContractLookup, ProtocolFinding } from '../review-protocol/deliveries.js';
import { readReviewerVerdict } from './delivery.js';
import type { LevelDefinition } from './level.js';
import { reviewersOf } from './level.js';

/** One reviewer whose note_downs reach a doer, and the level it reviews. */
export interface PassedDownSource {
  reviewer: string;
  level: string;
}

/** One note passed down: the reviewer's comment id, where it points and what it says. */
export interface PassedDownNote {
  id: string;
  anchor: string | null;
  text: string;
}

/** A reviewer's note_downs, as the doer below is shown them. */
export interface PassedDown {
  reviewer: string;
  level: string;
  notes: readonly PassedDownNote[];
}

/**
 * The reviewers whose note_downs reach the doer `activityType`: every reviewer, at every assurance
 * level, of every level that notes down to the doer's level — and, when `parentSkipped` and the
 * doer's level names a `parentWhenSkipped`, of every level that notes down to its skipped parent —
 * in declaration order. `[]` when the activity is no level's doer, or no level notes down to it.
 */
export function noteDownSourcesOf(
  levels: readonly LevelDefinition[],
  activityType: string,
  parentSkipped = false,
): PassedDownSource[] {
  const target = levels.find((level) => level.doer === activityType);
  if (target === undefined) return [];
  const targets = new Set([target.id]);
  if (parentSkipped && target.parentWhenSkipped !== undefined && target.parent !== null) {
    targets.add(target.parent);
  }
  return levels
    .filter((level) => level.noteDownTo !== null && targets.has(level.noteDownTo))
    .flatMap((level) => reviewersOf(level).map((reviewer) => ({ reviewer, level: level.id })));
}

/** The note_downs among a reviewer's findings, in its order. */
export function noteDownsOf(findings: readonly ProtocolFinding[]): PassedDownNote[] {
  return findings
    .filter((finding) => finding.kind === NOTE_DOWN_COMMENT_KIND)
    .map((finding) => ({ id: finding.id, anchor: finding.anchor, text: finding.text }));
}

/**
 * A source reviewer's note_downs off its stored output (`outputData`: its `contractId` and
 * `payload`), read through its contract's adapter; null when the output names no contract the
 * lookup knows as a reviewer's, its payload does not read, or it holds no note_down.
 */
export function passedDownOf(
  source: PassedDownSource,
  output: Readonly<Record<string, unknown>> | null,
  lookup: ProtocolContractLookup,
): PassedDown | null {
  if (output === null) return null;
  const verdict = readReviewerVerdict(output);
  const { contractId } = verdict;
  const payload = verdict.read.payloads.stored;
  if (contractId === null || payload === null || typeof payload !== 'object') {
    return null;
  }
  const contract = lookup(contractId);
  if (contract?.reviewProtocol.side !== 'reviewer') return null;
  const read = contract.readPayload(payload);
  if (read === null) return null;
  const notes = noteDownsOf(contract.reviewProtocol.findingsOf(read));
  return notes.length === 0 ? null : { ...source, notes };
}

/**
 * The brief section, one "Passed down from <reviewer>" heading per reviewer that passed notes;
 * null when none did — so a doer no note reached is shown nothing new.
 */
export function renderPassedDown(passed: readonly PassedDown[]): string | null {
  const blocks = passed
    .filter((entry) => entry.notes.length > 0)
    .map((entry) =>
      [
        `## Passed down from ${entry.reviewer}`,
        '',
        `The reviewer of the \`${entry.level}\` level found these below its level — details ` +
          'your level decides. Weigh each one in your work. They are guidance, not obligations ' +
          'on your list, and nothing was sent back over them.',
        '',
        ...entry.notes.map((note) => `- ${noteLine(note)}`),
      ].join('\n'),
    );
  return blocks.length === 0 ? null : blocks.join('\n\n');
}

function noteLine(note: PassedDownNote): string {
  const at = note.anchor === null ? '' : ` \`${note.anchor}\``;
  return `**${note.id}**${at} — ${note.text}`;
}
