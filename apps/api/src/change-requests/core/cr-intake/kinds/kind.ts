// A kind of work item as change request intake shapes it
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "The
// kinds"; decision 8). Each kind is a strategy: it brings its prompt, what its
// form already settled, its own notes and its extra gate rules. A new kind is
// a new module and its registration in `registry.ts`; nothing else in intake
// names a kind.

import type { RecordDecisionInput, RequestKind } from '@rogo/api-schemas';
import type { z } from 'zod';

import type { WorkItemForIntake } from '../../../../work-tracking/core/ports/WorkItemReader.port.js';
import type { GateRule } from '../gate/rules.js';

import type { OwnerShape } from '../shape.js';

import type { IntakeKindName } from './kind-name.js';

export type { IntakeKindName } from './kind-name.js';

export interface IntakeKind {
  kind: IntakeKindName;
  // How to shape this kind, in plain words: the kind's section of the prompt. `ownerShape`: the
  // shape the owner decided (`D-shape`), which a kind taking one change request words its
  // needs_epic line by (_plans/intake-reruns-and-ask-about-intake.md 3.3); absent, as before.
  promptSection(workItem: WorkItemForIntake, ownerShape?: OwnerShape): string;
  // The shared library's blocks its prompt carries after its section, by name
  // (`_blocks/<name>.md`), read through `IntakePrompts.block`
  // (_plans/high-level-design/plan.md, 3.2).
  blocks: readonly string[];
  // What the form already settled, as decisions with source 'carried', so the
  // analyst does not ask it again.
  carried(workItem: WorkItemForIntake): RecordDecisionInput[];
  // Its own notes in the proposal (`proposal.notes`).
  notesSchema: z.ZodType;
  // Its rules, on top of the rules every proposal meets.
  gateRules: GateRule[];
  // The kind every change request it makes carries; undefined when each
  // change request states its own.
  crKind(workItem: WorkItemForIntake): RequestKind | undefined;
}

// What a proposal of the kind looks like when no model shaped it: the notes
// the Null host posts, and whether it carries an Epic's plan. The kind
// contract checks that each kind's notes schema accepts its own example.
export interface IntakeKindExample {
  notes: Record<string, unknown>;
  plan: boolean;
}
