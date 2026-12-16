-- obligation-list-review-and-scoped-revision Phase 5 — the old review flow's
-- activities are retired: the design gate's three concern lenses
-- (`design_review_security`, `design_review_ops`, `design_review_cost`; one
-- reviewer per level replaced them), the doer's answer run to a reviewer's
-- questions (`answer_review_questions`) and the L3 refuter (`refutation`). No
-- gate runs any of them; the registry marks them dead
-- (`activities/dead-levels/definitions.ts`, `live: false`).
--
-- So every assignment of them goes, at every scope and every assurance level:
-- a row naming an agent for a step that never runs is a row the Activities
-- page shows and an operator tends for nothing. A row that is a review panel
-- takes its members with it (`activity_agent_panel_members` cascades from
-- `activity_agents`).
--
-- Their `activities` rows STAY: past CRs' `activity_records` name them (a
-- foreign key), and their records are still read. The seed skips a dead type
-- when it fills the global defaults (`prisma/seed-assignments.ts`,
-- `ensureGlobalDefaults`), so the next boot does not bring the rows back.
--
-- Data only: no schema change. Idempotent: a second run deletes nothing.
DELETE FROM "activity_agents"
WHERE "activity_type" IN (
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
  'answer_review_questions',
  'refutation'
);
