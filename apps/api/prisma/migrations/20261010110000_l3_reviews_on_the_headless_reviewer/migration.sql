-- review-panels 6.2 (Decisions: no person on the L3 reviews by default; R5) —
-- the L3 design, plan and code reviews fall to the headless reviewer, like L1
-- and L2. The default policy no longer names a person for them
-- (`core/assignments/global-default-policy.ts`: `EDITOR_L3_REVIEWS` and the
-- rig's `code_review_l3` default are gone).
--
-- The seed only FILLS a missing global assignment and never changes one that
-- exists (`prisma/seed.ts`, `ensureGlobalAssignment`). So a stack seeded
-- before this change keeps the rows the old policy wrote on a rig (local,
-- develop, prod): `design_review_l3` and `plan_review_l3` on the user-session
-- reviewer (`CATALOG_AGENT_IDS.userSessionReview`, …041), and `code_review_l3`
-- on the hosted session (`interactive`, …030) — or, in production, on the
-- own-editor producing agent (`userSession`, …040), set there by hand and
-- dormant while Rogo's repository row wins. Those rows move to the headless
-- reviewer (`headlessReviewer`, …044), so "no person on the L3 reviews" holds
-- on every stack.
--
-- Only the GLOBAL every-level row (`scope_id` and `assurance_level` NULL), and
-- only when it names exactly the old person agent. A row on any other agent, a
-- NULL agent (an explicit skip somebody chose), a level-keyed row or a row at
-- another scope stays as it is; a row set by hand to exactly the old agent
-- cannot be told from a seeded one and moves too. It runs once per database,
-- so a person put back afterwards stays. A fresh database has no rows to move
-- (migrations run before the seed); the EXISTS keeps the foreign key
-- satisfied on any database where the headless reviewer is missing. A hermetic
-- stack (e2e) has these rows on the Null agent, and they stay there.
--
-- Data only: no schema change.
UPDATE "activity_agents"
SET "agent_id" = '00000000-0000-4000-8000-000000000044',
    "updated_at" = CURRENT_TIMESTAMP
WHERE "scope_level" = 'global'
  AND "scope_id" IS NULL
  AND "assurance_level" IS NULL
  AND (
    (
      "activity_type" IN ('design_review_l3', 'plan_review_l3')
      AND "agent_id" = '00000000-0000-4000-8000-000000000041'
    )
    OR (
      "activity_type" = 'code_review_l3'
      AND "agent_id" IN (
        '00000000-0000-4000-8000-000000000030',
        '00000000-0000-4000-8000-000000000040'
      )
    )
  )
  AND EXISTS (
    SELECT 1 FROM "agents" WHERE "id" = '00000000-0000-4000-8000-000000000044'
  );
