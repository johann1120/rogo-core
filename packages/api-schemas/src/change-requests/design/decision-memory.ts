// Decision memory — the wire shapes of the `_rogo/decisions/` ADR store
// (design-stage req §24). Kept in the schemas package because THREE parties
// speak it: the design-triage submit payload (decisions recordable even at
// depth `minimal`, req §30), the solution-design submit payload, and the
// compiler that reads the store back off the worktree.
//
// The store itself (compiler, port, renderer, lifecycle) is the
// decision-memory module's; this file is only the shapes on the wire.

import { z } from 'zod';

export const decisionStatusSchema = z.enum(['proposed', 'accepted', 'superseded']);
export type DecisionStatus = z.infer<typeof decisionStatusSchema>;

// One decision as an ACTIVITY PROPOSES it. ADR-shaped on purpose: a decision
// without the forces that produced it is a fact nobody can revisit later.
export const proposedDecisionSchema = z.object({
  // Slug part only — the store composes `dm-<crNumber>-<slug>`.
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/, 'slug must be lowercase alphanumeric with dashes'),
  title: z.string().min(1).max(120),
  context: z.string().min(1).max(600), // the forces at play
  decision: z.string().min(1).max(400),
  consequences: z.string().min(1).max(600),
  // One-way doors get a heavier process downstream (req §31) — this field is
  // what the workflow's escalation reads.
  reversibility: z
    .enum(['one_way', 'two_way'])
    .describe(
      'Could this decision be undone later, cheaply? It is read by the machinery, not ' +
        'just by a person: a one-way door forces the heaviest review tier.\n' +
        'two_way: reverting the commit undoes it. Nothing outside the code has ' +
        'committed to it — no data written in the new shape, no caller depending on ' +
        'it, nothing published.\n' +
        'one_way: undoing it takes more than reverting — data already written in the ' +
        'new shape, a contract other people now depend on, something published or ' +
        'externally visible, or a migration that would need its own reverse ' +
        'migration.\n' +
        'Judge the DOOR, not the size: a one-line change that writes a new stored ' +
        'shape is one_way, and a large refactor nobody outside the code can observe ' +
        'is two_way. If you cannot say plainly how it would be undone, it is one_way.',
    ),
  // Id of the ACCEPTED decision this replaces. Validated against the store,
  // so it can never name a decision nobody made.
  supersedes: z.string().max(200).optional(),
  areas: z.array(z.string().max(64)).default([]),
  tags: z.array(z.string().max(64)).default([]),
});
export type ProposedDecision = z.infer<typeof proposedDecisionSchema>;

// The frontmatter of a stored `_rogo/decisions/<id>.md` file.
export const decisionFrontmatterSchema = z.object({
  id: z.string().regex(/^dm-\d+-[a-z0-9-]+$/),
  crNumber: z.number().int().positive(),
  title: z.string().min(1).max(120),
  status: decisionStatusSchema,
  reversibility: z.enum(['one_way', 'two_way']),
  supersedes: z.array(z.string()).default([]),
  supersededBy: z.string().nullable().default(null),
  areas: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  date: z.string(), // ISO date
});
export type DecisionFrontmatter = z.infer<typeof decisionFrontmatterSchema>;

export const decisionRecordSchema = decisionFrontmatterSchema.extend({
  context: z.string(),
  decision: z.string(),
  consequences: z.string(),
  // Repo-root-relative path of the file this record was read from.
  sourceFile: z.string(),
});
export type DecisionRecord = z.infer<typeof decisionRecordSchema>;

// Bad YAML, schema violations, duplicate ids and dangling `supersedes`
// targets become warnings — a broken decision file must never take a design
// down (the area-map compiler's discipline).
export const decisionIndexSchema = z.object({
  decisions: z.array(decisionRecordSchema),
  warnings: z.array(z.string()),
});
export type DecisionIndex = z.infer<typeof decisionIndexSchema>;
