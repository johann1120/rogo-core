// What the planner places (_plans/mvp-rework/08-planner.md): the detailed design's file list and
// its non-file work, read from 07's `detailed_design` record. The only planner code that knows the
// detailed design's field names — `detailedDesignFiles` (`prior-outputs.ts`) for the files, the
// stored payload's `otherArtifacts` for the rest. PURE.
//
// Whether the planner is held to them is TOLD, never sniffed: the step table's planner row carries
// `parameters: { detailedDesign: true }`, and a revise inherits it from its base
// (`ReviseBase.baseParameters`). A planner on a frozen pre-08 table is not told: its work beyond
// code is the planning triage's, and no placement rule runs.
//
// A third mode (design-levels-adoption 9.2): at a `minimal` triage the table skips the detailed
// design, and the row tells the planner so — `detailedDesign: 'skipped'`, over its literal `true`
// (`depth_parameters`). It then places the high-level design's components (`designComponentList`),
// and its work beyond code is read off those components and the design's risks
// (`solutionDesignBeyondCode`).

import { collapseWhitespace, isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { PriorOutputs } from '../../structured-contract/index.js';
import { detailedDesignFiles, priorPayload } from '../../structured-contract/index.js';
import { type DecisionSpecEdit, decisionSpecEditsOf } from '../test-determination/decision.js';
import type { BeyondCodeEntry } from './beyond-code.js';
import { numberEntries } from './beyond-code.js';

// A detailed-design file as a phase places it. `status` is what the phase declares: a `removed`
// file is there until the phase deletes it, so it is placed as `existing` (`file_missing` checks
// it); `designStatus` keeps the detail's own word for the brief.
export interface DesignFile {
  path: string;
  status: 'existing' | 'new';
  designStatus: 'existing' | 'new' | 'removed';
  areas: string[];
}

// The stored text's cap (`release-plan.ts`, a phase's `beyondCode` entry).
const BEYOND_CODE_MAX = 200;

const UNMAPPED = 'unmapped';

// The told flag's key on the step's parameters.
export const DETAILED_DESIGN_TOLD = 'detailedDesign';

// Its value when the table skipped the detailed design at the triage's depth (9.2).
export const DETAILED_DESIGN_SKIPPED = 'skipped';

/**
 * What the planner builds on: the detailed design (told `true`), the high-level design alone (told
 * `'skipped'` — a current table that ran no detailed design), or the planning triage (told nothing
 * — a frozen pre-08 table).
 */
export type PlannerMode = 'detailed_design' | 'solution_design' | 'planning_triage';

/** The mode these parameters tell; null when they say nothing about a detailed design. */
export function plannerModeOf(
  parameters: Readonly<Record<string, unknown>> | undefined,
): PlannerMode | null {
  if (parameters === undefined || !(DETAILED_DESIGN_TOLD in parameters)) return null;
  const told = parameters['detailedDesign'];
  if (told === true) return 'detailed_design';
  if (told === DETAILED_DESIGN_SKIPPED) return 'solution_design';
  return 'planning_triage';
}

/** A high-level design component as a plan that no detailed design preceded places it. */
export interface DesignComponent {
  key: string;
  name: string;
  change: string;
  kind: string | null;
  areas: string[];
  // Its first responsibility, the line the brief shows.
  does: string;
}

/** The high-level design's components that have a key, in its order, each once. */
export function designComponentList(priorOutputs: PriorOutputs): DesignComponent[] {
  const payload = priorPayload<{ components: unknown }>(priorOutputs, 'solution_architect');
  const components: readonly unknown[] = Array.isArray(payload.components)
    ? payload.components
    : [];
  const seen = new Set<string>();
  return components.flatMap((component) => {
    if (!isRecord(component)) return [];
    const key = stringOf(component['key']);
    if (key === '' || seen.has(key)) return [];
    seen.add(key);
    const kind = stringOf(component['kind']);
    const responsibility = component['responsibility'];
    return [
      {
        key,
        name: stringOf(component['name']),
        change: stringOf(component['change']),
        kind: kind === '' ? null : kind,
        areas: stringsOf(component['areas']).filter((area) => area !== UNMAPPED),
        does: Array.isArray(responsibility) ? stringOf(responsibility[0]) : '',
      },
    ];
  });
}

// A component of this kind is settings, rules or prompts (`componentKindSchema`): work a plan
// carries beyond its code, as the detailed design's `config` artifacts are.
const BEYOND_CODE_COMPONENT_KINDS: ReadonlySet<string> = new Set(['config']);

// A risk its owner is the operator for is work outside the code: a rollout step, a setting, a
// watch — what the planning triage once listed as rollout.
const BEYOND_CODE_RISK_OWNER = 'operator';

/**
 * The high-level design's work beyond code, numbered BC1…, when no detailed design ran (9.2): each
 * `config` component (`config: <name> — <its first responsibility>`, hinted by its key and areas),
 * then each risk the operator owns (`rollout: <risk> — <its mitigation, else its trigger>`, hinted
 * by its id), cut at a word to the stored cap.
 */
export function solutionDesignBeyondCode(priorOutputs: PriorOutputs): BeyondCodeEntry[] {
  const components = designComponentList(priorOutputs)
    .filter(
      (component) => component.kind !== null && BEYOND_CODE_COMPONENT_KINDS.has(component.kind),
    )
    .map((component) => ({
      text: entryText(`config: ${component.name}`, component.does),
      hint: [component.key, ...component.areas].join(', '),
    }));
  const payload = priorPayload<{ risks: unknown }>(priorOutputs, 'solution_architect');
  const risks: readonly unknown[] = Array.isArray(payload.risks) ? payload.risks : [];
  const rollout = risks.flatMap((risk) => {
    if (!isRecord(risk) || risk['owner'] !== BEYOND_CODE_RISK_OWNER) return [];
    const text = stringOf(risk['risk']);
    if (text === '') return [];
    const then = stringOf(risk['mitigation']) || stringOf(risk['trigger']);
    return [{ text: entryText(`rollout: ${text}`, then), hint: stringOf(risk['id']) }];
  });
  return numberEntries([...components, ...rollout]);
}

function entryText(head: string, tail: string): string {
  const text = tail === '' ? head : `${head} — ${tail}`;
  return cutAtWord(collapseWhitespace(text), BEYOND_CODE_MAX);
}

/** The detailed design's files, in its order, each once by path. Empty when none ran. */
export function designFileList(priorOutputs: PriorOutputs): DesignFile[] {
  const seen = new Set<string>();
  const files: DesignFile[] = [];
  for (const file of detailedDesignFiles(priorOutputs)) {
    const path = normalizeRepoPath(file.path) ?? file.path;
    if (seen.has(path)) continue;
    seen.add(path);
    files.push({
      path,
      status: file.status === 'new' ? 'new' : 'existing',
      designStatus: file.status,
      areas: file.areas,
    });
  }
  return files;
}

/**
 * The detailed design's non-file work, one entry per `otherArtifacts` line, numbered BC1…:
 * `${kind}: ${name} — ${change[0]}`, cut at a word to the stored cap; its hint is the line's
 * components and areas.
 */
export function designBeyondCode(priorOutputs: PriorOutputs): BeyondCodeEntry[] {
  const payload = priorPayload<{ otherArtifacts: unknown }>(priorOutputs, 'detailed_design');
  const lines: readonly unknown[] = Array.isArray(payload.otherArtifacts)
    ? payload.otherArtifacts
    : [];
  return numberEntries(
    lines.flatMap((line) => {
      if (!isRecord(line)) return [];
      const kind = stringOf(line['kind']);
      const name = stringOf(line['name']);
      if (kind === '' || name === '') return [];
      const change = Array.isArray(line['change']) ? stringOf(line['change'][0]) : '';
      const text = change === '' ? `${kind}: ${name}` : `${kind}: ${name} — ${change}`;
      return [{ text: cutAtWord(collapseWhitespace(text), BEYOND_CODE_MAX), hint: hintOf(line) }];
    }),
  );
}

const TEST_DECISION = 'test_determination';

export function decisionSpecList(priorOutputs: PriorOutputs): DecisionSpecEdit[] | null {
  if (!(TEST_DECISION in priorOutputs)) return null;
  return decisionSpecEditsOf(priorPayload(priorOutputs, TEST_DECISION));
}

/** Whether these parameters tell the planner a detailed design ran. Absent reads as no. */
export function toldDetailedDesign(
  parameters: Readonly<Record<string, unknown>> | undefined,
): boolean {
  return plannerModeOf(parameters) === 'detailed_design';
}

// The line's components, then its areas (`unmapped` is no area).
function hintOf(line: Record<string, unknown>): string {
  const components = stringsOf(line['components']);
  const areas = stringsOf(line['areas']).filter((area) => area !== UNMAPPED);
  return [...components, ...areas].join(', ');
}

// `text` within `max` characters, cut at the last word boundary that fits.
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : head).trimEnd();
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}
