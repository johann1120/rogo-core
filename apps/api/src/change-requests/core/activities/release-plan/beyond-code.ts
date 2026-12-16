// The work beyond code a release plan may carry (pipeline-efficiency #4b), numbered BC1… once and
// read by the planner's message (`promptBrief`), the gate context, `normalise` and the gate, so the
// ids the planner is shown are the ids Rogo expands and the entries the gate holds a plan to.
//
// Three sources (_plans/mvp-rework/08-planner.md). A planner told a detailed design ran takes the
// detailed design's non-file list (`design-files.ts`, `designBeyondCode`). One told the table
// skipped it (a `minimal` triage, design-levels-adoption 9.2) takes the high-level design's `config`
// components and operator-owned risks (`solutionDesignBeyondCode`). A planner on a frozen pre-08
// table is not told, and takes the planning triage's `beyondCode` entries — phase order, then entry
// order — as before.
//
// Before this the planner re-worded the list, and a gate that could only ask
// "did any survive?" let it invent entries: CR-3 kept a files-less `closeout`
// phase alive with two beyondCode lines the triage never had.

import { collapseWhitespace, isRecord } from '@rogo/api-schemas/primitives';

import type { PriorOutputs } from '../../structured-contract/index.js';
import { priorPayload } from '../../structured-contract/index.js';

export interface BeyondCodeEntry {
  // `BC1`, `BC2`, … — positional over the whole list.
  id: string;
  // The entry exactly as a plan stores it.
  text: string;
  // Where it came from — a hint at which phase owns it: the triage phase that named it
  // (`triage P2`), or the detailed design's components and areas.
  hint: string;
}

export type BeyondCodeSource = 'detailed_design' | 'solution_design' | 'planning_triage';

const ID_PREFIX = 'BC';

/** What named the list, as a sentence names it: `the detailed design`, `the planning triage`. */
export function beyondCodeSourceName(source: BeyondCodeSource): string {
  if (source === 'detailed_design') return 'the detailed design';
  if (source === 'solution_design') return 'the high-level design';
  return 'the planning triage';
}

function briefHeading(source: BeyondCodeSource): string {
  return `## Work beyond code — ${beyondCodeSourceName(source)}'s list`;
}

/** Texts with their hints, numbered BC1… in order. A blank text is skipped. */
export function numberEntries(
  entries: readonly { text: string; hint: string }[],
): BeyondCodeEntry[] {
  const numbered: BeyondCodeEntry[] = [];
  for (const entry of entries) {
    if (entry.text.trim() === '') continue;
    numbered.push({
      id: `${ID_PREFIX}${String(numbered.length + 1)}`,
      text: entry.text,
      hint: entry.hint,
    });
  }
  return numbered;
}

export function triageBeyondCode(priorOutputs: PriorOutputs): BeyondCodeEntry[] {
  const triage = priorPayload<{ phases: unknown }>(priorOutputs, 'planning_triage');
  const phases: readonly unknown[] = Array.isArray(triage.phases) ? triage.phases : [];
  return numberBeyondCode(phases);
}

// The numbering over the triage's phases as stored.
export function numberBeyondCode(phases: readonly unknown[]): BeyondCodeEntry[] {
  const entries: { text: string; hint: string }[] = [];
  for (const phase of phases) {
    if (!isRecord(phase)) continue;
    const phaseId = typeof phase['id'] === 'string' ? phase['id'] : '';
    const named = phase['beyondCode'];
    const items: readonly unknown[] = Array.isArray(named) ? named : [];
    for (const item of items) {
      if (typeof item !== 'string') continue;
      entries.push({ text: item, hint: `triage ${phaseId}` });
    }
  }
  return numberEntries(entries);
}

// The planner's work-beyond-code section. Always rendered: that the list is empty is what makes
// every entry refusable, and the planner has to be told.
export function renderBeyondCodeList(
  entries: readonly BeyondCodeEntry[],
  source: BeyondCodeSource,
): string {
  const from = beyondCodeSourceName(source);
  if (entries.length === 0) {
    return [
      briefHeading(source),
      '',
      `${capitalised(from)} named no work beyond code, so every phase's \`beyondCode\` stays empty: any entry is refused. Work that changes a file belongs in the phase \`files\`, with a step.`,
    ].join('\n');
  }
  return [
    briefHeading(source),
    '',
    `A phase carries work beyond code from this list only, by id — \`beyondCode: ["BC1"]\` — and Rogo stores the entry as listed. Put every entry in the phase that owns the work. An entry not on this list is refused: a phase cannot add work beyond code ${from} never named, and work that changes a file belongs in the phase \`files\`, with a step.`,
    '',
    ...entries.map((entry) => entryLine(entry)),
  ].join('\n');
}

// The untold brief (a frozen pre-08 table): the triage's list.
export function renderBeyondCodeBrief(priorOutputs: PriorOutputs): string {
  return renderBeyondCodeList(triageBeyondCode(priorOutputs), 'planning_triage');
}

function entryLine(entry: BeyondCodeEntry): string {
  const hint = entry.hint.trim() === '' ? '' : ` (${entry.hint})`;
  // One line: an entry may carry its own line breaks, and a list item that wraps into the next
  // reads as two entries.
  return `- \`${entry.id}\` — ${collapseWhitespace(entry.text)}${hint}`;
}

export function capitalised(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

// The listed entry a submitted value names, or undefined: its id — any case,
// quotes or backticks around it — or its text, surrounding whitespace aside.
// Lenient on purpose: it is `normalise`'s matcher, and each of these names one
// entry without a guess. The gate then holds the stored value to the exact
// text.
export function listedEntry(
  value: string,
  listed: readonly BeyondCodeEntry[],
): BeyondCodeEntry | undefined {
  const trimmed = value.trim();
  const token = trimmed.replaceAll('`', '').replaceAll('"', '').replaceAll("'", '').toUpperCase();
  return (
    listed.find((entry) => entry.id === token) ??
    listed.find((entry) => entry.text.trim() === trimmed)
  );
}
